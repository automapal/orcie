// D114 host agents: an agent that runs Claude Code in a tmux session on the owner's Mac, outside any container.
// Ported from the legacy tmux bridge (legacy server/src/tmux-bridge.ts, 2cdd8bd: the link check, typing a turn in with
// send-keys, reading the screen with capture-pane, interrupt), session part only: agents reach Orcie through its MCP endpoint,
// never the legacy per-agent host-tools scripts. Author: automapal-backend-dev.
//
// Everything that touches tmux goes through `HostRunner`, so the rules here are tested with a fake; the real tmux only runs on
// the Mac (the commander's hook run and acceptance walk).
import { isAbsolute, relative, sep } from "node:path";

export interface RunResult { readonly code: number; readonly stdout: string; readonly stderr: string }
/** Runs one program with its arguments (never through a shell). */
export interface HostRunner { run(cmd: string, args: readonly string[]): Promise<RunResult> }

export type FolderRefusal = "folder_not_absolute" | "folder_missing" | "folder_outside_home" | "folder_is_home" | "folder_in_data" | "folder_unsafe";

/**
 * The row's folder rule: inside the owner's home folder, not the home folder itself, and not inside Orcie's data folder.
 * Paths are compared after resolving symlinks (`realpath`), so a link inside home that points elsewhere is judged by its target.
 * `realpath` returns undefined for a folder that doesn't exist.
 */
/** The folder as typed: `~` alone or `~/…` is the owner's home; anything else is returned unchanged (and judged by hostFolderRefusal). */
export function expandHome(folder: string, home: string): string {
  const f = folder.trim();
  if (f === "~") return home;
  return f.startsWith("~/") ? `${home.replace(/\/+$/, "")}/${f.slice(2)}` : f;
}

export function hostFolderRefusal(folder: string, o: { home: string; dataDir: string; realpath: (p: string) => string | undefined }): FolderRefusal | undefined {
  if (!isAbsolute(folder)) return "folder_not_absolute";
  const real = o.realpath(folder);
  if (real === undefined) return "folder_missing";
  const home = o.realpath(o.home) ?? o.home, data = o.realpath(o.dataDir) ?? o.dataDir;
  const inside = (child: string, parent: string) => { const r = relative(parent, child); return r === "" || (!r.startsWith("..") && !isAbsolute(r) && r.split(sep)[0] !== ".."); };
  if (real === home) return "folder_is_home";
  if (!inside(real, home)) return "folder_outside_home";
  if (inside(real, data) || inside(data, real)) return "folder_in_data"; // nor a folder that holds Orcie's data
  // QA on 6077e4a2 (lead's rule): a file written there runs as the owner later (LaunchAgents at login, shell and tool config,
  // ssh keys, git hooks). Any part below home that starts with a dot, ~/Library and ~/Applications; without letter case (a Mac).
  const parts = relative(home, real).split(sep).map((x) => x.toLowerCase());
  if (parts.some((x) => x.startsWith(".")) || parts[0] === "library" || parts[0] === "applications") return "folder_unsafe";
  return undefined;
}

const AGENT_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** The tmux session of a host agent; the owner can watch it with `tmux attach -t orcie-<agent id>`. */
export const sessionName = (agentId: string): string => {
  if (!AGENT_ID.test(agentId)) throw new Error("not an agent id");
  return `orcie-${agentId}`;
};

/** Claude Code prints this while a turn runs; when it is gone and the screen holds still, the session is idle. */
export const BUSY_MARK = "esc to interrupt";
/** Claude Code's first-run questions, which the pre-seeded config answers; one on screen means the seed didn't hold. */
export const FIRST_RUN_DIALOG = /Detected a custom API key|use this API key|Do you trust the files|trust this folder/i;
const defaultPidAlive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as { code?: string }).code === "EPERM"; } };
/**
 * Claude Code's input line. On a real pane (2.1.346, commander's capture) it is the line between the last two rules of "\u2500":
 * "\u276f" and a no-break space when empty, "\u276f [Pasted text #1 +16 lines]" while a paste waits; the transcript is above the
 * first rule. Without the rules (an older or narrower screen), the last 6 non-empty lines are looked at instead.
 */
const RULE = /^\s*\u2500{10,}\s*$/;
/** An empty input line: the prompt and nothing after it (a dialog's "\u276f 1. Yes" choice is not one). */
const EMPTY_PROMPT = /^[\s\u2502|]*[>\u276f]\s*$/;
export function inputLines(screen: string): string[] {
  const lines = screen.split("\n");
  const rules = lines.map((l, i) => (RULE.test(l) ? i : -1)).filter((i) => i >= 0);
  if (rules.length >= 2) { const [a, b] = rules.slice(-2) as [number, number]; return lines.slice(a + 1, b); }
  return lines.filter((l) => l.trim()).slice(-6);
}
/**
 * capture-pane -p -e output as plain text without the dimmed spans. An owner-started session shows a dimmed placeholder hint on its
 * empty input line (`❯ Try "how do I log an error?"`; the wording changes between versions), so the ready-prompt check drops text
 * drawn with SGR 2 (until 22 or 0, or the end of the line) and every other escape, then looks for the bare prompt.
 */
export function withoutDim(raw: string): string {
  return raw.split("\n").map((line) => {
    let dim = false, out = "", last = 0;
    for (const m of line.matchAll(/\u001b\[([0-9;:]*)m|\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g)) {
      if (!dim) out += line.slice(last, m.index);
      last = m.index + m[0].length;
      if (m[1] === undefined) continue;
      const ps = m[1] === "" ? ["0"] : m[1].split(/[;:]/);
      for (let i = 0; i < ps.length; i++) {
        const n = Number(ps[i] || 0);
        if (n === 38 || n === 48 || n === 58) i += ps[i + 1] === "5" ? 2 : ps[i + 1] === "2" ? 4 : 0;
        else if (n === 2) dim = true;
        else if (n === 0 || n === 22) dim = false;
      }
    }
    return dim ? out : out + line.slice(last);
  }).join("\n");
}
/**
 * QA on 7a229137: the prompt counts only in the input box, not a "> " quoted in the agent's output above it. Ready means the input
 * line is the bare prompt (commander: "\u276f" and whitespace), so a first-run dialog's "\u276f 1. Yes" choice never counts.
 */
export const readyPrompt = (screen: string) => inputLines(screen).some((l) => EMPTY_PROMPT.test(l));
/**
 * QA on 1b7c2b1f: a first-run dialog on screen, never the transcript. With an input box (two rules) only what is below the last
 * rule is looked at; the transcript is above the box, so a reply that talks about "use this API key" never counts. A fresh
 * session showing the dialog has no transcript yet, so without a box the whole screen is looked at.
 */
export function firstRunDialog(screen: string): boolean {
  const lines = screen.split("\n");
  const rules = lines.map((l, i) => (RULE.test(l) ? i : -1)).filter((i) => i >= 0);
  const where = rules.length >= 2 ? lines.slice(rules.at(-1)! + 1) : lines;
  return FIRST_RUN_DIALOG.test(where.join("\n"));
}
/** The prompt still holds a paste: Claude Code's placeholder in the input box. */
export const holdsPaste = (screen: string) => inputLines(screen).some((l) => /\[Pasted text #\d+/.test(l));

export interface TmuxBridge {
  alive(agentId: string): Promise<boolean>;
  /** Starts the session in `folder` running `command` (argv), with `env` set in the session only. False: tmux refused. */
  start(agentId: string, folder: string, command: readonly string[], env: Readonly<Record<string, string>>): Promise<boolean>;
  stop(agentId: string): Promise<void>;
  /** Types `text` in and presses Enter. Long text goes in through a tmux buffer from a private file, never as typed keys. */
  type(agentId: string, text: string): Promise<boolean>;
  /** The last lines of the screen (joined wrapped lines), or "" when the session is gone. */
  screen(agentId: string, lines?: number): Promise<string>;
  /** Escape: Claude Code stops the running turn. */
  interrupt(agentId: string): Promise<void>;
  /** Idle: not showing the busy mark, and the screen the same on two looks `gapMs` apart. */
  idle(agentId: string, gapMs?: number): Promise<boolean>;
  /** #195: false when a linked session's pane runs something other than Claude Code (a shell). Always true for Orcie's own sessions. */
  claudeHere?(agentId: string): Promise<boolean>;
  /** #195: true when another tmux session runs Claude Code in the same folder as this linked session (their transcripts can't be told apart). Always false for Orcie's own sessions. */
  folderShared?(agentId: string): Promise<boolean>;
}

export interface TmuxBridgeDeps {
  runner: HostRunner;
  /** Writes `text` to a new private file (mode 600) and returns its path; `remove` deletes it after tmux read it. */
  tempFile: { write(text: string): string; remove(path: string): void };
  sleep(ms: number): Promise<void>;
  /** The tmux program (default "tmux"). */
  tmux?: string;
  /** Whether a process is still running (default: signal 0), and how to end one (default: process.kill). */
  pidAlive?(pid: number): boolean;
  kill?(pid: number, signal: "SIGTERM" | "SIGKILL"): void;
  /** How long stop() waits for Claude Code to exit before it is killed (default 10 s). */
  exitMs?: number;
  /** How long type() waits for the ready prompt (default 30 s), and its polling step (default 100 ms). */
  readyMs?: number;
  typeStepMs?: number;
  /** #195: the owner's own tmux session this agent is linked to, if any. Every call then targets it instead of `orcie-<id>`. */
  sessionOf?(agentId: string): string | undefined;
}

export function createTmuxBridge(d: TmuxBridgeDeps): TmuxBridge {
  const tmux = d.tmux ?? "tmux";
  /** tmux's exact-name target (`=name`), so `orcie-ab` never matches a session called `orcie-abc`. */
  const target = (agentId: string) => `=${d.sessionOf?.(agentId) ?? sessionName(agentId)}`;
  /** A pane target: tmux wants `=name:` for a window or pane of an exact-named session. */
  const pane = (agentId: string) => `${target(agentId)}:`;
  const t = (args: readonly string[]) => d.runner.run(tmux, ["-u", ...args]); // -u: UTF-8 even with no LANG (launchd)
  const bridge: TmuxBridge = {
    async alive(agentId) { return (await t(["has-session", "-t", target(agentId)])).code === 0; },
    async start(agentId, folder, command, env) {
      if (command.length === 0) return false;
      const e = Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
      return (await t(["new-session", "-d", "-s", sessionName(agentId), "-c", folder, "-x", "200", "-y", "50", ...e, "--", ...command])).code === 0;
    },
    // Commander's walk on 0553373d: Claude Code writes its config (.claude.json) as it exits, so an old session still exiting
    // after kill-session overwrote the next start's seed (the new key unapproved: a "use this API key?" dialog). stop() waits
    // for the pane's own process to be gone, and kills it if it is still there after `exitMs`.
    async stop(agentId) {
      if (d.sessionOf?.(agentId)) return; // #195: a linked session is the owner's; Orcie never ends it
      const r = await t(["display-message", "-p", "-t", pane(agentId), "#{pane_pid}"]);
      const pid = r.code === 0 && /^\d{1,10}$/.test(r.stdout.trim()) ? Number(r.stdout.trim()) : undefined;
      await t(["kill-session", "-t", target(agentId)]);
      if (pid === undefined || pid <= 1) return;
      const alive = d.pidAlive ?? defaultPidAlive, kill = d.kill ?? ((p: number, s: "SIGTERM" | "SIGKILL") => { try { process.kill(p, s); } catch { /* gone */ } });
      const step = d.typeStepMs ?? 100;
      for (let i = 0; i * step < (d.exitMs ?? 10_000); i++) { if (!alive(pid)) return; await d.sleep(step); }
      kill(pid, "SIGKILL");
      for (let i = 0; i < 20 && alive(pid); i++) await d.sleep(step);
    },
    // Commander's walk on 6077e4a2: Enter right after the paste was taken as part of it (a long or multi-line message sat in the
    // prompt as "[Pasted text #1 +16 lines]" and the turn hung), and a session just restarted wasn't ready for it. So: wait for
    // the ready prompt, paste, wait until the paste shows, then Enter, and Enter again while the prompt still holds it.
    async claudeHere(agentId) {
      if (d.sessionOf?.(agentId) === undefined) return true;
      return isClaudeCommand((await t(["display-message", "-p", "-t", pane(agentId), "#{pane_current_command}"])).stdout);
    },
    async folderShared(agentId) {
      const me = d.sessionOf?.(agentId);
      if (me === undefined) return false;
      const all = await listTmuxSessions(d.runner, tmux);
      const mine = all.find((s) => s.name === me);
      return mine !== undefined && all.some((s) => s.name !== me && s.folder === mine.folder && isClaudeCommand(s.command));
    },
    async type(agentId, text) {
      // #195: a linked session is the owner's, and nothing says Claude Code is still in it. Text pasted into a shell would run as
      // commands on the Mac, so check the pane's program before waiting, and again right before the paste.
      const claudeHere = () => bridge.claudeHere!(agentId);
      if (!(await claudeHere())) return false;
      const look = (n = 60) => bridge.screen(agentId, n);
      const step = d.typeStepMs ?? 100;
      const waitFor = async (ok: (s: string) => boolean, ms: number) => { for (let i = 0; i * step <= ms; i++) { const s = await look(); if (ok(s)) return s; await d.sleep(step); } return undefined; };
      // Ready is read from the screen with its colours (the owner's placeholder hint is dimmed); busy, dialogs and the paste
      // checks use the plain screen.
      const readyNow = async () => { const r = await t(["capture-pane", "-p", "-e", "-J", "-S", "-60", "-t", pane(agentId)]); return r.code === 0 && readyPrompt(withoutDim(r.stdout)); };
      let first: string | undefined;
      for (let i = 0; i * step <= (d.readyMs ?? 30_000); i++) {
        const s = await look();
        if (firstRunDialog(s) || (await readyNow())) { first = s; break; }
        await d.sleep(step);
      }
      if (first === undefined) return false;
      // A first-run dialog (a key or a folder Orcie didn't pre-seed) is never typed into: the session ends, and the next turn
      // starts it fresh with a fresh seed (commander's walk on 0553373d).
      if (!(await readyNow())) { await bridge.stop(agentId); return false; }
      const before = await look();
      const buf = `orcie-in-${agentId}`;
      if (!(await claudeHere())) return false;
      const file = d.tempFile.write(text);
      try {
        if ((await t(["load-buffer", "-b", buf, file])).code !== 0) return false;
        if ((await t(["paste-buffer", "-d", "-p", "-b", buf, "-t", pane(agentId)])).code !== 0) return false;
      } finally { d.tempFile.remove(file); }
      const pasted = await waitFor((s) => s !== before, 5_000);
      if (pasted === undefined) return false; // the paste never showed
      for (let attempt = 0; attempt < 4; attempt++) {
        if ((await t(["send-keys", "-t", pane(agentId), "Enter"])).code !== 0) return false;
        const sent = await waitFor((s) => s.includes(BUSY_MARK) || (s !== pasted && !holdsPaste(s)), 2_000);
        if (sent !== undefined) return true;
      }
      return false;
    },
    async screen(agentId, lines = 200) {
      const r = await t(["capture-pane", "-p", "-J", "-S", `-${lines}`, "-t", pane(agentId)]);
      return r.code === 0 ? r.stdout : "";
    },
    async interrupt(agentId) { await t(["send-keys", "-t", pane(agentId), "Escape"]); },
    async idle(agentId, gapMs = 1500) {
      const a = await bridge.screen(agentId, 60);
      if (!a || a.includes(BUSY_MARK)) return false;
      await d.sleep(gapMs);
      const b = await bridge.screen(agentId, 60);
      return b === a && !b.includes(BUSY_MARK);
    },
  };
  return bridge;
}

export type HostState = "running" | "stopped" | "crashed";

export interface HostSessions {
  /** What the agent and Health check show. */
  state(agentId: string): HostState;
  /** Starts the session if it isn't running (the owner's Restart, a turn, `up`). Clears a crash. */
  start(agentId: string): Promise<HostState>;
  /** Ends it on purpose (lay off, the switch off, `down`): not a crash. */
  stop(agentId: string): Promise<void>;
  /** The watchdog's look: a session that died without `stop` is restarted once; dying again leaves it crashed. */
  check(agentId: string): Promise<HostState>;
  /** Every agent this knows of, for the switch-off and `down`. */
  known(): readonly string[];
  /** #195: set while a linked session's pane is not running Claude Code (a turn was refused, nothing sent); cleared by `clearAttention`. */
  attention?(agentId: string): "not_claude" | "folder_shared" | undefined;
  /** Flags the agent and audits `host.<kind>` (default `not_claude`) every time. */
  flagAttention?(agentId: string, kind?: "not_claude" | "folder_shared"): void;
  clearAttention?(agentId: string): void;
}

export interface HostSessionsDeps {
  bridge: TmuxBridge;
  /** The agent's folder, the command line and the session env, built fresh for each start (the per-start settings file). */
  launch(agentId: string): { folder: string; command: readonly string[]; env: Readonly<Record<string, string>> } | undefined;
  audit(kind: string, agentId: string): void;
  /** #195: true for an agent linked to a tmux session the owner started. Orcie never starts, restarts or kills such a session. */
  linked?(agentId: string): boolean;
}

export function createHostSessions(d: HostSessionsDeps): HostSessions {
  const st = new Map<string, { state: HostState; restarts: number }>();
  const get = (id: string) => st.get(id) ?? { state: "stopped" as HostState, restarts: 0 };
  const launch = async (id: string): Promise<boolean> => {
    const l = d.launch(id);
    if (!l) return false;
    return d.bridge.start(id, l.folder, l.command, l.env);
  };
  const attn = new Map<string, "not_claude" | "folder_shared">();
  return {
    attention: (id) => attn.get(id),
    flagAttention(id, kind = "not_claude") { attn.set(id, kind); d.audit(`host.${kind}`, id); }, // every refused turn is audited
    clearAttention(id) { attn.delete(id); },
    state: (id) => get(id).state,
    async start(id) {
      if (d.linked?.(id)) {
        attn.delete(id); // a relink or Restart starts the check over
        const up = await d.bridge.alive(id);
        st.set(id, { state: up ? "running" : "stopped", restarts: 0 });
        if (!up) d.audit("host.link_lost", id);
        return get(id).state;
      }
      if (await d.bridge.alive(id)) { st.set(id, { state: "running", restarts: 0 }); return "running"; }
      const ok = await launch(id);
      st.set(id, { state: ok ? "running" : "crashed", restarts: 0 });
      d.audit(ok ? "host.session_started" : "host.session_failed", id);
      return get(id).state;
    },
    async stop(id) {
      attn.delete(id);
      if (!d.linked?.(id)) await d.bridge.stop(id); // a linked session is the owner's: unlinking leaves it running
      st.set(id, { state: "stopped", restarts: 0 });
      d.audit(d.linked?.(id) ? "host.session_unlinked" : "host.session_stopped", id);
    },
    async check(id) {
      const cur = get(id);
      if (cur.state !== "running") return cur.state;
      if (await d.bridge.alive(id)) return "running";
      // #195: the owner's own session ended. Never started by Orcie, so never started again: the agent reads as stopped, and a start attaches again if the owner brings the session back.
      if (d.linked?.(id)) { st.set(id, { state: "stopped", restarts: 0 }); d.audit("host.link_lost", id); return "stopped"; }
      // It died on its own. Once: start it again. A second death stays crashed until the owner restarts it.
      if (cur.restarts >= 1) { st.set(id, { state: "crashed", restarts: cur.restarts }); d.audit("host.session_crashed", id); return "crashed"; }
      const ok = await launch(id);
      st.set(id, { state: ok ? "running" : "crashed", restarts: cur.restarts + 1 });
      d.audit(ok ? "host.session_restarted" : "host.session_crashed", id);
      return get(id).state;
    },
    known: () => [...st.keys()],
  };
}

// ---------------------------------------------------------------- the turn

/**
 * The per-turn settings file passed with `--settings` (row D114: written fresh and read-only before every turn, in Orcie's data
 * folder, never in the agent's working folder). The same hooks as a container agent's managed settings (D39, D69): every tool
 * call asks Orcie first, and a non-zero exit blocks it. On the host these are a guard against mistakes, not a wall: the agent runs
 * as the owner and could edit the file.
 */
export function hostSettings(o: { node: string; nodeArgs?: readonly string[]; preHook: string; postHook: string }): Record<string, unknown> {
  const clean = "/usr/bin/env -u NODE_OPTIONS -u NODE_PATH -u LD_PRELOAD -u LD_LIBRARY_PATH -u DYLD_INSERT_LIBRARIES";
  const q = (p: string) => `'${p.replace(/'/g, `'\\''`)}'`;
  // #643: in the single executable `node` is the binary, which runs a script given as `__hook <file>` (tools/sea-launcher.cjs).
  const run = [o.node, ...(o.nodeArgs ?? [])].map(q).join(" ");
  return {
    env: { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" },
    hooks: {
      PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: `${clean} ${run} ${q(o.preHook)} || exit 2`, timeout: 30 }] }],
      PostToolUse: [{ matcher: "*", hooks: [{ type: "command", command: `${clean} ${run} ${q(o.postHook)}`, timeout: 10 }] }],
    },
  };
}

/**
 * The reply of a turn from Claude Code's transcript (JSON lines, in the agent's own config folder inside Orcie's data): the text of
 * the assistant entries after the last entry of the owner's prompt, lines from `fromLine` on. Tool calls and tool results are left
 * out; a line that doesn't parse is skipped. Undefined: no assistant text yet.
 */
export function replyFromTranscript(jsonl: string, fromLine = 0): string | undefined {
  const lines = jsonl.split("\n").slice(fromLine);
  const texts: string[] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    let e: { type?: unknown; message?: { role?: unknown; content?: unknown } };
    try { e = JSON.parse(line); } catch { continue; }
    if (e.type === "user") {
      // A user entry that is only tool results belongs to the turn; a real prompt starts a new one.
      const c = e.message?.content;
      const onlyResults = Array.isArray(c) && c.length > 0 && c.every((x) => (x as { type?: unknown })?.type === "tool_result");
      if (!onlyResults) texts.length = 0;
      continue;
    }
    if (e.type !== "assistant" || e.message?.role !== "assistant") continue;
    const c = e.message.content;
    if (typeof c === "string") { texts.push(c); continue; }
    if (Array.isArray(c)) for (const x of c) if ((x as { type?: unknown })?.type === "text" && typeof (x as { text?: unknown }).text === "string") texts.push((x as { text: string }).text);
  }
  const out = texts.map((t) => t.trim()).filter(Boolean).join("\n\n");
  return out || undefined;
}

export type HostTurnResult = { ok: true; text: string } | { ok: false; reason: "not_running" | "not_claude" | "folder_shared" | "busy" | "type_failed" | "timeout" | "no_reply" };

/** The agent's newest transcript file and its text (both "" when none yet). */
export interface HostTranscript { path: string; text: string }

export interface HostTurnDeps {
  bridge: TmuxBridge;
  /** The agent's newest transcript as it is now. A restarted session writes a new file, so the turn's offset is kept per path. */
  transcript(agentId: string): HostTranscript;
  sleep(ms: number): Promise<void>;
  now(): number;
  pollMs?: number;
  /** How long to wait for the session to be idle before typing the batch in (default 2 min). */
  waitIdleMs?: number;
}

/**
 * One turn: only when the session is idle (the next batch waits, D114), type the prompt in, wait for Claude Code to start and then
 * be idle again, and read the reply from the transcript lines written since. `timeoutMs` bounds the whole turn; on a timeout the
 * running turn is interrupted.
 */
export async function runHostTurn(d: HostTurnDeps, agentId: string, prompt: string, timeoutMs: number): Promise<HostTurnResult> {
  const poll = d.pollMs ?? 1000;
  if (!(await d.bridge.alive(agentId))) return { ok: false, reason: "not_running" };
  if (d.bridge.claudeHere && !(await d.bridge.claudeHere(agentId))) return { ok: false, reason: "not_claude" };
  // A second Claude Code started in the same folder after the link mixes the transcripts: refuse before anything is sent.
  if (d.bridge.folderShared && (await d.bridge.folderShared(agentId))) return { ok: false, reason: "folder_shared" };
  // The batch is typed in only once the session is idle (a fresh session is still starting, or the owner is typing in it):
  // wait for that, up to `waitIdleMs`; still busy then, the batch waits for the next wake.
  const idleBy = d.now() + (d.waitIdleMs ?? 120_000);
  while (!(await d.bridge.idle(agentId, Math.min(poll, 1500)))) {
    if (d.now() >= idleBy) return { ok: false, reason: "busy" };
    if (!(await d.bridge.alive(agentId))) return { ok: false, reason: "not_running" };
    await d.sleep(poll);
  }
  // Lines already there count only in the same file: after a restart Claude Code writes a new, shorter transcript, which is read
  // from its start (commander's walk on eb578929: an old file's line count read the new one past its end, so no reply).
  const before = d.transcript(agentId);
  const lines = before.text.split("\n").length - 1;
  const since = () => { const t = d.transcript(agentId); return replyFromTranscript(t.text, t.path === before.path ? lines : 0); };
  if (!(await d.bridge.type(agentId, prompt))) {
    // type() refuses when the pane stops running Claude Code before the paste: that is not_claude, not a typing failure
    if (d.bridge.claudeHere && !(await d.bridge.claudeHere(agentId))) return { ok: false, reason: "not_claude" };
    return { ok: false, reason: "type_failed" };
  }
  const end = d.now() + timeoutMs;
  let started = false;
  while (d.now() < end) {
    await d.sleep(poll);
    if (!(await d.bridge.alive(agentId))) return { ok: false, reason: "not_running" };
    const scr = await d.bridge.screen(agentId, 60);
    if (scr.includes(BUSY_MARK)) { started = true; continue; }
    // Idle again: done once it ran, or once the transcript shows an answer (a very short turn may never show the mark).
    const reply = since();
    if ((started || reply !== undefined) && (await d.bridge.idle(agentId, Math.min(poll, 1500)))) {
      const r = since();
      return r !== undefined ? { ok: true, text: r } : { ok: false, reason: "no_reply" };
    }
  }
  await d.bridge.interrupt(agentId);
  return { ok: false, reason: "timeout" };
}

// ---------------------------------------------------------------- #195: link an agent to a tmux session that already runs

/** A session the owner started themselves (not one of Orcie's `orcie-<id>`). */
export interface TmuxSessionInfo { readonly name: string; readonly windows: number; readonly attached: boolean; readonly folder: string; /** The program in the active pane (tmux's pane_current_command). */ readonly command: string }
/**
 * Whether a pane's program is Claude Code: `claude` (`claude.exe` for the native install), or the bare version number Claude Code shows on macOS
 * (`2.0.14`). Anything else (zsh, bash, vim, ...) is not, and nothing is pasted into it.
 */
export const isClaudeCommand = (cmd: string): boolean => /^(claude(\.exe)?|\d+\.\d+\.\d+[\w.-]*)$/.test(cmd.trim());
/** A name Orcie will link: plain characters only (it goes to tmux as `=name`), never one of Orcie's own sessions. */
const LINK_NAME = /^[A-Za-z0-9_.@+-]{1,64}$/;
export const linkableName = (name: string): boolean => LINK_NAME.test(name) && !name.startsWith("orcie-");

/** The owner's running tmux sessions, without Orcie's own and without names that can't be linked. No tmux server: none. */
export async function listTmuxSessions(runner: HostRunner, tmux = "tmux"): Promise<TmuxSessionInfo[]> {
  const r = await runner.run(tmux, ["-u", "list-sessions", "-F", "#{session_name}|#{session_windows}|#{session_attached}|#{pane_current_command}|#{pane_current_path}"]);
  if (r.code !== 0) return [];
  const out: TmuxSessionInfo[] = [];
  const lines = r.stdout.split("\n").filter((l) => l.trim());
  // Output that isn't in the format we asked for is an error, not "no sessions" (a mangled separator once emptied the list silently).
  if (lines.length > 0 && !lines.some((l) => l.split("|").length >= 5)) throw new Error("tmux list-sessions output not in the expected format");
  for (const line of lines) {
    const [name, windows, attached, command = "", ...folder] = line.split("|"); // not a tab: tmux without a UTF-8 locale (launchd has no LANG) prints a tab in -F as "_"
    if (!name || !linkableName(name)) continue;
    out.push({ name, windows: Number(windows) || 1, attached: Number(attached) > 0, command, folder: folder.join("|") });
  }
  return out;
}
