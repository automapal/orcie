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

export type FolderRefusal = "folder_not_absolute" | "folder_missing" | "folder_outside_home" | "folder_is_home" | "folder_in_data";

/**
 * The row's folder rule: inside the owner's home folder, not the home folder itself, and not inside Orcie's data folder.
 * Paths are compared after resolving symlinks (`realpath`), so a link inside home that points elsewhere is judged by its target.
 * `realpath` returns undefined for a folder that doesn't exist.
 */
export function hostFolderRefusal(folder: string, o: { home: string; dataDir: string; realpath: (p: string) => string | undefined }): FolderRefusal | undefined {
  if (!isAbsolute(folder)) return "folder_not_absolute";
  const real = o.realpath(folder);
  if (real === undefined) return "folder_missing";
  const home = o.realpath(o.home) ?? o.home, data = o.realpath(o.dataDir) ?? o.dataDir;
  const inside = (child: string, parent: string) => { const r = relative(parent, child); return r === "" || (!r.startsWith("..") && !isAbsolute(r) && r.split(sep)[0] !== ".."); };
  if (real === home) return "folder_is_home";
  if (!inside(real, home)) return "folder_outside_home";
  if (inside(real, data) || inside(data, real)) return "folder_in_data"; // nor a folder that holds Orcie's data
  return undefined;
}

const AGENT_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** The tmux session of a host agent; the owner can watch it with `tmux attach -t orcie-<agent id>`. */
export const sessionName = (agentId: string): string => {
  if (!AGENT_ID.test(agentId)) throw new Error("not an agent id");
  return `orcie-${agentId}`;
};
/** tmux's exact-name target (`=name`), so `orcie-ab` never matches a session called `orcie-abc`. */
const target = (agentId: string) => `=${sessionName(agentId)}`;
/** A pane target: tmux wants `=name:` for a window or pane of an exact-named session. */
const pane = (agentId: string) => `${target(agentId)}:`;

/** Claude Code prints this while a turn runs; when it is gone and the screen holds still, the session is idle. */
export const BUSY_MARK = "esc to interrupt";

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
}

export interface TmuxBridgeDeps {
  runner: HostRunner;
  /** Writes `text` to a new private file (mode 600) and returns its path; `remove` deletes it after tmux read it. */
  tempFile: { write(text: string): string; remove(path: string): void };
  sleep(ms: number): Promise<void>;
  /** The tmux program (default "tmux"). */
  tmux?: string;
}

export function createTmuxBridge(d: TmuxBridgeDeps): TmuxBridge {
  const tmux = d.tmux ?? "tmux";
  const t = (args: readonly string[]) => d.runner.run(tmux, args);
  const bridge: TmuxBridge = {
    async alive(agentId) { return (await t(["has-session", "-t", target(agentId)])).code === 0; },
    async start(agentId, folder, command, env) {
      if (command.length === 0) return false;
      const e = Object.entries(env).flatMap(([k, v]) => ["-e", `${k}=${v}`]);
      return (await t(["new-session", "-d", "-s", sessionName(agentId), "-c", folder, "-x", "200", "-y", "50", ...e, "--", ...command])).code === 0;
    },
    async stop(agentId) { await t(["kill-session", "-t", target(agentId)]); },
    async type(agentId, text) {
      const buf = `orcie-in-${agentId}`;
      const file = d.tempFile.write(text);
      try {
        if ((await t(["load-buffer", "-b", buf, file])).code !== 0) return false;
        if ((await t(["paste-buffer", "-d", "-p", "-b", buf, "-t", pane(agentId)])).code !== 0) return false;
        return (await t(["send-keys", "-t", pane(agentId), "Enter"])).code === 0;
      } finally { d.tempFile.remove(file); }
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
}

export interface HostSessionsDeps {
  bridge: TmuxBridge;
  /** The agent's folder, the command line and the session env, built fresh for each start (the per-start settings file). */
  launch(agentId: string): { folder: string; command: readonly string[]; env: Readonly<Record<string, string>> } | undefined;
  audit(kind: string, agentId: string): void;
}

export function createHostSessions(d: HostSessionsDeps): HostSessions {
  const st = new Map<string, { state: HostState; restarts: number }>();
  const get = (id: string) => st.get(id) ?? { state: "stopped" as HostState, restarts: 0 };
  const launch = async (id: string): Promise<boolean> => {
    const l = d.launch(id);
    if (!l) return false;
    return d.bridge.start(id, l.folder, l.command, l.env);
  };
  return {
    state: (id) => get(id).state,
    async start(id) {
      if (await d.bridge.alive(id)) { st.set(id, { state: "running", restarts: 0 }); return "running"; }
      const ok = await launch(id);
      st.set(id, { state: ok ? "running" : "crashed", restarts: 0 });
      d.audit(ok ? "host.session_started" : "host.session_failed", id);
      return get(id).state;
    },
    async stop(id) {
      await d.bridge.stop(id);
      st.set(id, { state: "stopped", restarts: 0 });
      d.audit("host.session_stopped", id);
    },
    async check(id) {
      const cur = get(id);
      if (cur.state !== "running") return cur.state;
      if (await d.bridge.alive(id)) return "running";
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
