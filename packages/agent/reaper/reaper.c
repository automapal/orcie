// exec-reaper (P1, row P (c); lead on aaca743): runs one command so that nothing it starts outlives it.
//   exec-reaper <timeout-seconds> <command>
// It marks itself a child subreaper (PR_SET_CHILD_SUBREAPER), so every orphan the command makes, after setsid or a double
// fork included, is re-parented to it rather than to init. It runs `/bin/sh -c <command>` with stdin on /dev/null. When sh
// exits, at the timeout, on SIGTERM/SIGINT/SIGHUP, or when its own parent (the MCP server) dies (PR_SET_PDEATHSIG), it
// sweeps: every descendant found through /proc is stopped, then killed, and reaped, repeated until none is left, so a fork
// loop can't outrun it. Exit status: sh's; 124 on timeout; 143 when stopped by a signal or its parent's death; 125 if it
// could not start; 126 if the sweep could not stop everything (never reported as a clean exit). No privileges needed.
//
//   exec-reaper --wrap <program> [args...]
// The second layer (QA on fc9dd16): the MCP server runs under this, so if a per-call reaper is itself SIGKILLed mid-call
// (OOM, a hard kill), its orphans come here instead of to init. Every 100 ms, any direct child other than <program> is an
// orphan: it and its descendants are stopped and killed. When <program> exits, or this gets SIGTERM/SIGINT/SIGHUP or loses
// its parent, everything below it is swept and it exits with <program>'s status. stdio is inherited.
#define _GNU_SOURCE
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#define MAXP 65536
static volatile sig_atomic_t stop_req = 0, alarm_hit = 0;
static void on_sig(int s) { if (s == SIGALRM) alarm_hit = 1; stop_req = 1; }

// Every non-blocking reap goes through here, so the --wrap program's exit status is kept whoever reaps it. Before this, a
// sweep's waitpid(-1) could reap the program in the same pass that killed its fresh orphan; its status was lost and wrap()
// waited forever (CI run 47470439786, the "--wrap: when the wrapped program exits" test hung the codex-gate job).
static pid_t tracked = -1;
static int tracked_done = 0, tracked_status = 0;
static void reap_nohang(void) {
  int st; pid_t w;
  while ((w = waitpid(-1, &st, WNOHANG)) > 0)
    if (w == tracked) { tracked_done = 1; tracked_status = st; }
}

static int ppid_of(int pid) {
  char path[64], buf[512];
  snprintf(path, sizeof path, "/proc/%d/stat", pid);
  int fd = open(path, O_RDONLY);
  if (fd < 0) return -1;
  ssize_t n = read(fd, buf, sizeof buf - 1);
  close(fd);
  if (n <= 0) return -1;
  buf[n] = 0;
  char *r = strrchr(buf, ')');
  if (!r) return -1;
  char st; int pp;
  if (sscanf(r + 2, "%c %d", &st, &pp) != 2) return -1;
  return pp;
}

// Descendants of `self`: walk every process's parent chain.
static int descendants(int self, int *out) {
  static int pids[MAXP], pps[MAXP];
  int n = 0, k = 0;
  DIR *d = opendir("/proc");
  if (!d) return -1;
  struct dirent *e;
  while ((e = readdir(d)) && n < MAXP) {
    char *end; long p = strtol(e->d_name, &end, 10);
    if (*end || p <= 0) continue;
    int pp = ppid_of((int)p);
    if (pp < 0) continue;
    pids[n] = (int)p; pps[n] = pp; n++;
  }
  closedir(d);
  for (int i = 0; i < n; i++) {
    int cur = pps[i], hops = 0;
    while (cur > 1 && cur != self && hops++ < 4096) {
      int j; for (j = 0; j < n && pids[j] != cur; j++) {}
      if (j == n) break;
      cur = pps[j];
    }
    if (cur == self) out[k++] = pids[i];
  }
  return k;
}

// Returns 0 once nothing is left below `self`, -1 if it gave up (round limit, or /proc unreadable).
static int sweep(int self) {
  static int ds[MAXP];
  for (int round = 0; round < 1000; round++) {
    int k = descendants(self, ds);
    if (k <= 0) { reap_nohang(); if (k == 0) return 0; return -1; }
    for (int i = 0; i < k; i++) kill(ds[i], SIGSTOP);
    for (int i = 0; i < k; i++) kill(ds[i], SIGKILL);
    struct timespec ts = {0, 2000000};
    nanosleep(&ts, NULL);
    reap_nohang();
  }
  return -1;
}

// Kill `root` and everything below it, repeating until none is left.
static void sweep_subtree(int root) {
  static int ds[MAXP];
  for (int round = 0; round < 1000; round++) {
    int k = descendants(root, ds);
    if (kill(root, 0) != 0 && k <= 0) return;
    kill(root, SIGSTOP);
    for (int i = 0; i < k; i++) kill(ds[i], SIGSTOP);
    for (int i = 0; i < k; i++) kill(ds[i], SIGKILL);
    kill(root, SIGKILL);
    struct timespec ts = {0, 2000000};
    nanosleep(&ts, NULL);
    reap_nohang();
    if (k <= 0) return;
  }
}

// Direct children of `self`.
static int children(int self, int *out) {
  int k = 0;
  DIR *d = opendir("/proc");
  if (!d) return -1;
  struct dirent *e;
  while ((e = readdir(d)) && k < MAXP) {
    char *end; long p = strtol(e->d_name, &end, 10);
    if (*end || p <= 0) continue;
    if (ppid_of((int)p) == self) out[k++] = (int)p;
  }
  closedir(d);
  return k;
}

static int wrap(char **prog) {
  int self = getpid();
  pid_t main_pid = fork();
  if (main_pid < 0) { perror("fork"); return 125; }
  if (main_pid == 0) {
    signal(SIGTERM, SIG_DFL); signal(SIGINT, SIG_DFL); signal(SIGHUP, SIG_DFL);
    execvp(prog[0], prog);
    _exit(127);
  }
  tracked = main_pid;
  static int kids[MAXP];
  int code = -1;
  while (!stop_req) {
    reap_nohang();
    if (tracked_done) { code = WIFEXITED(tracked_status) ? WEXITSTATUS(tracked_status) : 128 + WTERMSIG(tracked_status); break; }
    int k = children(self, kids);
    for (int i = 0; i < k; i++) if (kids[i] != main_pid) sweep_subtree(kids[i]);
    struct timespec ts = {0, 100000000};
    nanosleep(&ts, NULL);
  }
  // Stopped by a signal: the program may have been reaped in the same pass (lead on 6f2ae24). Then keep its real status, and
  // never signal its pid, which this process has reaped and the kernel may already have reused.
  if (code < 0) { reap_nohang(); if (tracked_done) code = WIFEXITED(tracked_status) ? WEXITSTATUS(tracked_status) : 128 + WTERMSIG(tracked_status); }
  if (code < 0) kill(main_pid, SIGTERM);
  if (sweep(self) != 0) { fprintf(stderr, "exec-reaper: could not stop every process\n"); return 126; }
  return code < 0 ? 143 : code;
}

int main(int argc, char **argv) {
  // The parent before any prctl: if it changes later, the parent died (pid 1 or a subreaper above took this process).
  pid_t parent = getppid();
  if (argc >= 3 && strcmp(argv[1], "--wrap") == 0) {
    if (prctl(PR_SET_CHILD_SUBREAPER, 1) != 0) { perror("PR_SET_CHILD_SUBREAPER"); return 125; }
    struct sigaction wa; memset(&wa, 0, sizeof wa); wa.sa_handler = on_sig;
    sigaction(SIGTERM, &wa, NULL); sigaction(SIGINT, &wa, NULL); sigaction(SIGHUP, &wa, NULL);
    prctl(PR_SET_PDEATHSIG, SIGTERM);
    if (getppid() != parent) return 125;
    return wrap(argv + 2);
  }
  if (argc != 3) { fprintf(stderr, "usage: exec-reaper <timeout-seconds> <command>\n"); return 125; }
  int timeout = atoi(argv[1]);
  if (timeout < 1 || timeout > 3600) { fprintf(stderr, "bad timeout\n"); return 125; }
  if (prctl(PR_SET_CHILD_SUBREAPER, 1) != 0) { perror("PR_SET_CHILD_SUBREAPER"); return 125; }
  struct sigaction sa; memset(&sa, 0, sizeof sa); sa.sa_handler = on_sig;
  sigaction(SIGTERM, &sa, NULL); sigaction(SIGINT, &sa, NULL); sigaction(SIGHUP, &sa, NULL); sigaction(SIGALRM, &sa, NULL);
  prctl(PR_SET_PDEATHSIG, SIGTERM);
  if (getppid() != parent) return 125; // the parent is already gone
  int self = getpid();
  pid_t sh = fork();
  if (sh < 0) { perror("fork"); return 125; }
  if (sh == 0) {
    int nul = open("/dev/null", O_RDONLY);
    if (nul >= 0) { dup2(nul, 0); close(nul); }
    signal(SIGTERM, SIG_DFL); signal(SIGINT, SIG_DFL); signal(SIGHUP, SIG_DFL);
    execl("/bin/sh", "sh", "-c", argv[2], (char *)NULL);
    _exit(127);
  }
  alarm((unsigned)timeout);
  int status = 0, code = -1, timed = 0;
  for (;;) {
    pid_t w = waitpid(-1, &status, 0);
    if (w == sh) { code = WIFEXITED(status) ? WEXITSTATUS(status) : 128 + WTERMSIG(status); break; }
    if (w < 0 && errno == EINTR && stop_req) { timed = alarm_hit ? 1 : 2; break; }
    if (w < 0 && errno == ECHILD) break;
  }
  if (sweep(self) != 0) { fprintf(stderr, "exec-reaper: could not stop every process\n"); return 126; }
  if (timed == 1) return 124; // the timeout
  if (timed == 2) return 143; // stopped: SIGTERM, SIGINT or SIGHUP, or the parent died
  return code < 0 ? 125 : code;
}
