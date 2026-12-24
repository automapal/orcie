// D114: the real pieces behind the host agents' tmux bridge, on the owner's Mac. Author: automapal-backend-dev.
// tmux runs with execFile and fixed argv, never a shell string, and with a bare environment: the tmux server keeps the environment
// of the client that started it and hands it to every session, so the Orcie server's own variables (its service token, cloud keys)
// must never reach it. Everything an agent's session needs is set per session with `-e` (see hostLaunch).
// Each host agent has its own folder in Orcie's data folder (mode 700): its CLAUDE_CONFIG_DIR, so the owner's ~/.claude is never
// read or written; its settings file (written fresh and read-only); and its private temp files for typed-in batches.
import { execFile } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { basename, join } from "node:path";
import { hostConnectorServer } from "./host-hook.js";
import { hostSettings, sessionName, type HostRunner, type HostTranscript } from "../domain/host-agents.js";

/** The only variables the tmux client (and so the tmux server and every session) inherits. */
export const TMUX_ENV_KEYS = ["PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "LC_CTYPE", "TERM", "TMPDIR", "SHELL"] as const;

export function bareEnv(from: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of TMUX_ENV_KEYS) { const v = from[k]; if (typeof v === "string") out[k] = v; }
  if (!out["TERM"]) out["TERM"] = "xterm-256color";
  return out;
}

export function execRunner(o: { env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}): HostRunner {
  const env = bareEnv(o.env ?? process.env);
  return {
    run: (cmd, args) => new Promise((res) => {
      execFile(cmd, [...args], { env, timeout: o.timeoutMs ?? 15_000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
        const code = err ? (typeof (err as { code?: unknown }).code === "number" ? (err as { code: number }).code : 1) : 0;
        res({ code, stdout: String(stdout), stderr: String(stderr) });
      });
    }),
  };
}

/** The agent's own folder in the data folder: `<dataDir>/host-agents/<id>`, mode 700. */
export function hostAgentDir(dataDir: string, agentId: string): string {
  sessionName(agentId); // validates the id: it becomes a path segment
  const root = join(dataDir, "host-agents");
  const dir = join(root, agentId);
  for (const p of [root, dir, join(dir, "config"), join(dir, "tmp")]) { mkdirSync(p, { recursive: true, mode: 0o700 }); chmodSync(p, 0o700); }
  return dir;
}

/** Private files for typed-in batches: a random name, mode 600, in the agent's own tmp folder, removed after tmux read it. */
export function privateTempFiles(dir: string): { write(text: string): string; remove(path: string): void } {
  return {
    write(text) {
      const p = join(dir, `in-${randomBytes(12).toString("hex")}`);
      writeFileSync(p, text, { mode: 0o600, flag: "wx" });
      return p;
    },
    remove(p) { rmSync(p, { force: true }); },
  };
}

/** Writes the settings file fresh and read-only (0400): an old one is removed first, so the agent can't have edited it in between. */
export function writeHostSettings(dir: string, o: { node: string; nodeArgs?: readonly string[]; preHook: string; postHook: string }): string {
  const p = join(dir, "settings.json");
  rmSync(p, { force: true });
  writeFileSync(p, JSON.stringify(hostSettings(o), null, 2), { mode: 0o400, flag: "wx" });
  return p;
}

/**
 * D114 slice 2b: the --mcp-config file, naming only Orcie's MCP endpoint with this session's key, written fresh and read-only
 * (0400) at each start in the agent's own Orcie folder (which the file tools refuse). With --strict-mcp-config no other MCP
 * server is read (not the folder's .mcp.json, not the user's).
 */
/**
 * #642 [automapal-orcie-be-4]: one more entry per connector the agent has ticked tools of at this start, `<url>/c/<server>`, on
 * the same endpoint and key (the server is the MCP client; the connector's URL and header never reach the Mac). A name that breaks
 * the connector name rules throws. A connector ticked later shows up after the session restarts.
 */
export function writeHostMcpConfig(dir: string, o: { url: string; sessionKey: string; connectors?: readonly string[] }): string {
  const p = join(dir, "mcp.json");
  const entry = (url: string) => ({ type: "http", url, headers: { Authorization: `Bearer ${o.sessionKey}` } });
  const servers: Record<string, ReturnType<typeof entry>> = { orcie: entry(o.url) };
  for (const s of o.connectors ?? []) {
    if (!hostConnectorServer(s) || Object.hasOwn(servers, s)) throw new Error("invalid connector name");
    servers[s] = entry(`${o.url}/c/${s}`);
  }
  rmSync(p, { force: true });
  writeFileSync(p, JSON.stringify({ mcpServers: servers }, null, 2), { mode: 0o400, flag: "wx" });
  return p;
}

/**
 * The newest transcript of the agent's Claude Code: `<config>/projects/<project>/<session>.jsonl`, read whole, with its path
 * (both "" when none yet). Each new session writes a new file, so a turn keys its offset to the path (commander's walk on eb578929).
 * Only the agent's own config folder is looked at.
 */
export function readTranscript(configDir: string, onlyFolder?: string): HostTranscript {
  const projects = join(configDir, "projects");
  // #195: with a folder, only that folder's transcripts (Claude Code names the project folder after the path, every other character a dash).
  // The stored folder is a realpath; on macOS /tmp is /private/tmp, and Claude may have named the folder either way, so both match.
  const dash = (f: string) => f.replace(/[^A-Za-z0-9]/g, "-");
  const only = onlyFolder === undefined ? undefined : new Set([dash(onlyFolder), dash(onlyFolder.replace(/^\/private(?=\/)/, "")), dash(`/private${onlyFolder.replace(/^\/private(?=\/)/, "")}`)]);
  if (!existsSync(projects)) return { path: "", text: "" };
  let best: { path: string; at: number } | undefined;
  for (const proj of readdirSync(projects, { withFileTypes: true })) {
    if (!proj.isDirectory() || (only !== undefined && !only.has(proj.name))) continue;
    const pd = join(projects, proj.name);
    for (const f of readdirSync(pd, { withFileTypes: true })) {
      if (!f.isFile() || !f.name.endsWith(".jsonl")) continue;
      const path = join(pd, f.name);
      const at = statSync(path).mtimeMs;
      if (!best || at > best.at) best = { path, at };
    }
  }
  return best ? { path: best.path, text: readFileSync(best.path, "utf8") } : { path: "", text: "" };
}

const SNAPSHOT_HASH = /^[0-9a-f]{64}$/;

/** A read-only tree (0500 dirs) can't be removed as it is: open it up first. Symlinks are not followed. */
function removeTree(p: string): void {
  let st; try { st = lstatSync(p); } catch { return; }
  if (st.isDirectory()) {
    chmodSync(p, 0o700);
    for (const n of readdirSync(p)) removeTree(join(p, n));
  }
  rmSync(p, { recursive: true, force: true });
}

function copyReadOnly(from: string, to: string): void {
  mkdirSync(to, { mode: 0o700 });
  for (const n of readdirSync(from)) {
    const src = join(from, n), dst = join(to, n), st = lstatSync(src);
    if (st.isDirectory()) copyReadOnly(src, dst);
    else if (st.isFile()) writeFileSync(dst, readFileSync(src), { mode: 0o400, flag: "wx" });
    else throw new Error("a skills snapshot holds only files and folders");
  }
  chmodSync(to, 0o500);
}

/**
 * #642 slice 4 [automapal-orcie-be-4]: the agent's skills snapshot (domain/skills.ts, `<data>/skills/<agent>/<hash>`) copied
 * into its own folder as `<dir>/skills/<hash>`, files 0400 and folders 0500, for `--plugin-dir`. Other copies are removed. With
 * no snapshot, `<dir>/skills` is removed and nothing is returned (the session gets no plugin).
 */
export function writeHostSkills(dir: string, snap?: { dir: string; hash: string }): string | undefined {
  const root = join(dir, "skills");
  if (!snap) { removeTree(root); return undefined; }
  if (!SNAPSHOT_HASH.test(snap.hash)) throw new Error("invalid skills snapshot");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const target = join(root, snap.hash);
  // Copied fresh at every start (the session runs as the same user and could have changed an old copy), under a temporary
  // name first, so a crash mid-copy never leaves a half snapshot under the hash.
  const tmp = join(root, `.tmp-${randomBytes(6).toString("hex")}`);
  try { copyReadOnly(snap.dir, tmp); } catch (e) { removeTree(tmp); throw e; }
  for (const n of readdirSync(root)) if (n !== basename(tmp)) removeTree(join(root, n));
  renameSync(tmp, target);
  return target;
}

/**
 * The command line and session env for one start. The model goes through Orcie's tunnel with a key bound to this session
 * (`baseUrl`, `sessionKey`); no key of the owner's is set, and the config folder is the agent's own.
 */
export function hostLaunch(o: { claude: string; dir: string; settingsPath: string; baseUrl: string; sessionKey: string; model?: string; /** D114 slice 2: the hook decision endpoint, for the PreToolUse hook. */ hookUrl?: string; /** Slice 2b: writeHostMcpConfig's file. */ mcpConfigPath?: string; /** #642 slice 4: writeHostSkills's folder. */ pluginDir?: string }): {
  command: readonly string[]; env: Readonly<Record<string, string>>;
} {
  return {
    // QA on 7fd9f653: only the agent's own config (`user` is its CLAUDE_CONFIG_DIR) and the --settings file are read, never the
    // folder's .claude/settings*.json (their hooks would run on the Mac without the PreToolUse gate), and no .mcp.json from it.
    // Commander's walk on 9f1176ed: Claude Code 2.1.346 starts in auto mode, whose afk beta the tunnel refuses (auto mode runs its
    // own classifier calls). dontAsk: no prompts, and anything not allowed is denied.
    command: [o.claude, "--settings", o.settingsPath, "--setting-sources", "user", "--strict-mcp-config", ...(o.mcpConfigPath ? ["--mcp-config", o.mcpConfigPath] : []), ...(o.pluginDir ? ["--plugin-dir", o.pluginDir] : []), "--permission-mode", "dontAsk", ...(o.model ? ["--model", o.model] : [])],
    env: {
      CLAUDE_CONFIG_DIR: join(o.dir, "config"),
      ANTHROPIC_BASE_URL: o.baseUrl,
      ANTHROPIC_API_KEY: o.sessionKey,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      DISABLE_AUTOUPDATER: "1",
      ...(o.hookUrl ? { ORCIE_HOST_HOOK: o.hookUrl } : {}),
    },
  };
}

/**
 * QA on 7fd9f653: a fresh CLAUDE_CONFIG_DIR shows Claude Code's first-run screens (onboarding, "use this API key?", trust this
 * folder), which would take the typed batch. The agent's own `.claude.json` is written before each start with those answered:
 * onboarding done, this session's key approved (Claude Code keeps its last 20 characters), and the folder trusted. Other
 * fields an earlier run wrote are kept.
 */
export function seedClaudeConfig(configDir: string, folder: string, sessionKey: string): string {
  const p = join(configDir, ".claude.json");
  let cur: Record<string, unknown> = {};
  try { const v = JSON.parse(readFileSync(p, "utf8")) as unknown; if (v && typeof v === "object" && !Array.isArray(v)) cur = v as Record<string, unknown>; } catch { /* none yet */ }
  const projects = (cur["projects"] && typeof cur["projects"] === "object" ? cur["projects"] : {}) as Record<string, Record<string, unknown>>;
  const next = {
    ...cur,
    hasCompletedOnboarding: true,
    customApiKeyResponses: { approved: [sessionKey.slice(-20)], rejected: [] },
    projects: { ...projects, [folder]: { ...(projects[folder] ?? {}), hasTrustDialogAccepted: true } },
  };
  writeFileSync(p, JSON.stringify(next, null, 2), { mode: 0o600 });
  chmodSync(p, 0o600);
  return p;
}
