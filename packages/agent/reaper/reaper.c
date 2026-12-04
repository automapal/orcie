// exec-reaper (P1, row P (c); lead on aaca743): runs one command so that nothing it starts outlives it.
//   exec-reaper <timeout-seconds> <command>
// It marks itself a child subreaper (PR_SET_CHILD_SUBREAPER), so every orphan the command makes, after setsid or a double
// fork included, is re-parented to it rather than to init. It runs `/bin/sh -c <command>` with stdin on /dev/null. When sh
// exits, at the timeout, on SIGTERM/SIGINT/SIGHUP, or when its own parent (the MCP server) dies (PR_SET_PDEATHSIG), it
// sweeps: every descendant found through /proc is stopped, then killed, and reaped, repeated until none is left, so a fork
// loop can't outrun it. Exit status: sh's, or 124 on timeout, 125 if it could not start. No privileges needed.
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
static volatile sig_atomic_t stop_req = 0;
static void on_sig(int s) { (void)s; stop_req = 1; }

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

static void sweep(int self) {
  static int ds[MAXP];
  for (int round = 0; round < 1000; round++) {
    int k = descendants(self, ds);
    if (k <= 0) { while (waitpid(-1, NULL, WNOHANG) > 0) {} if (k == 0) return; }
    for (int i = 0; i < k; i++) kill(ds[i], SIGSTOP);
    for (int i = 0; i < k; i++) kill(ds[i], SIGKILL);
    struct timespec ts = {0, 2000000};
    nanosleep(&ts, NULL);
    while (waitpid(-1, NULL, WNOHANG) > 0) {}
  }
}

int main(int argc, char **argv) {
  if (argc != 3) { fprintf(stderr, "usage: exec-reaper <timeout-seconds> <command>\n"); return 125; }
  int timeout = atoi(argv[1]);
  if (timeout < 1 || timeout > 3600) { fprintf(stderr, "bad timeout\n"); return 125; }
  if (prctl(PR_SET_CHILD_SUBREAPER, 1) != 0) { perror("PR_SET_CHILD_SUBREAPER"); return 125; }
  struct sigaction sa; memset(&sa, 0, sizeof sa); sa.sa_handler = on_sig;
  sigaction(SIGTERM, &sa, NULL); sigaction(SIGINT, &sa, NULL); sigaction(SIGHUP, &sa, NULL); sigaction(SIGALRM, &sa, NULL);
  prctl(PR_SET_PDEATHSIG, SIGTERM);
  if (getppid() == 1) return 125; // the parent is already gone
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
    if (w < 0 && errno == EINTR && stop_req) { timed = 1; break; }
    if (w < 0 && errno == ECHILD) break;
  }
  sweep(self);
  if (timed) return 124;
  return code < 0 ? 125 : code;
}
