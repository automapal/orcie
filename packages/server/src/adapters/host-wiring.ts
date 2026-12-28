// D114: everything a host agent needs, built from the server's own store and switch. Author: automapal-backend-dev.
// The server builds this when it is given `hostAgents` (main.ts, on a Mac with tmux and Claude Code): the tmux sessions, the
// session-bound tunnel keys, the host provider and the tunnel's checks. A session's key is made when the session starts and
// dropped when it stops, so a session from an earlier server run (whose key this run never made) is ended and started fresh.
// Slice 2: the PreToolUse hook asks Orcie's hook decision endpoint (host-hook.ts) with the session's key, inside an Orcie turn only.
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createHostSessions, createTmuxBridge, listTmuxSessions, type TmuxSessionInfo, type HostRunner, type HostSessions, type HostTurnDeps } from "../domain/host-agents.js";
import { createHostProvider } from "./host-provider.js";
import { createHostKeys, type HostTunnelDeps } from "./host-tunnel.js";
import { createHostTurns, HOST_PRE_HOOK, hostConnectorServer, type HostHookDeps } from "./host-hook.js";
import { execRunner, hostAgentDir, hostLaunch, privateTempFiles, readTranscript, seedClaudeConfig, writeHostMcpConfig, writeHostSettings, writeHostSkills } from "./host-tmux.js";
import { anthropicRules, createModelLimiter, createProviderCooldown, type ProviderCooldown } from "./model-proxy.js";
import type { AiProvider, ConnectorTools } from "../ports.js";

export interface HostAgentsConfig {
  /** Absolute paths: the Claude Code CLI and the node that runs the hook scripts. */
  readonly claude: string;
  readonly node: string;
  /** #643: arguments before the hook script (the single executable: ["__hook"]). */
  readonly nodeArgs?: readonly string[];
  readonly tmux?: string;
  /** Tests: a fake tmux. */
  readonly runner?: HostRunner;
}

export interface HostWiringDeps {
  dataDir: string;
  cfg: HostAgentsConfig;
  /** The Settings switch. */
  enabled(): boolean;
  /** The agent's folder and hired model, or undefined when it is no host agent. */
  agent(agentId: string): { folder: string; model: string; webAllowed: boolean } | undefined;
  /** The owner's Claude sign-in, used upstream only. */
  credential(): string | undefined;
  /** The tunnel's base URL on the loopback listener (known once the server listens). */
  baseUrl(): string;
  /** QA on 6077e4a2: the hire folder rule, checked again at every session start (a folder hired before it may break it). */
  folderRefusal?(folder: string): string | undefined;
  /** The hook decision endpoint's URL on the same listener. */
  hookUrl(): string;
  /** Slice 2b: Orcie's MCP endpoint on the same listener. Absent: the session gets no Orcie tools. */
  mcpUrl?(): string;
  /** #642 [automapal-orcie-be-4]: the connector tools the agent has ticked now (an entry per connector in mcp.json at each start). */
  connectors?(agentId: string): ConnectorTools;
  /** #642 slice 4 [automapal-orcie-be-4]: the agent's skills snapshot (folder and hash), or undefined when it has none. */
  skills?(agentId: string): { dir: string; hash: string } | undefined;
  /** #195: the tmux session an agent is linked to (one the owner started), or undefined. */
  linked?(agentId: string): string | undefined;
  /** #195: where Claude Code keeps its transcripts for sessions the owner started (default: ~/.claude). */
  claudeHome?: string;
  audit(kind: string, agentId: string, detail?: string): void;
  /** #1007 follow-up [automapal-orcie-be-2]: the Claude provider's cooldown, so a 429 on the owner's sign-in (the host
   *  credential, key "") also stops the container agents on it, and theirs stops the tunnel. Absent: the tunnel's own. */
  cooldown?: ProviderCooldown;
  /** The model-call audit sink that honours a repeatKey (one row per cooldown's 429s). Absent: audit("model.call", ...). */
  modelAudit?(agentId: string, detail: string, repeatKey?: string): void;
  /** [automapal-orcie-be-3] D46 betas amendment: a beta dropped from a host agent's call (as ClaudeProviderOptions.betaDropped). */
  betaDropped?(agentId: string, name: string): void;
}

export interface HostWiring { tmux: { list(): Promise<TmuxSessionInfo[]> }; sessions: HostSessions; provider: AiProvider; tunnel: HostTunnelDeps; hook: HostHookDeps }

/** The post-hook does nothing yet; the pre-hook asks Orcie (HOST_PRE_HOOK). */
const NO_OP_POST_HOOK = "process.exit(0);\n";

function writeHookScripts(dataDir: string): { pre: string; post: string } {
  const dir = join(dataDir, "host-agents", "hooks");
  mkdirSync(dir, { recursive: true, mode: 0o700 }); chmodSync(dir, 0o700);
  const put = (name: string, text: string) => { const p = join(dir, name); rmSync(p, { force: true }); writeFileSync(p, text, { mode: 0o400, flag: "wx" }); return p; };
  return { pre: put("pre-tool.cjs", HOST_PRE_HOOK), post: put("post-tool.cjs", NO_OP_POST_HOOK) };
}

export function createHostWiring(d: HostWiringDeps): HostWiring {
  const keys = createHostKeys();
  const hooks = writeHookScripts(d.dataDir);
  const issued = new Set<string>();
  const runner = d.cfg.runner ?? execRunner();
  const tmpFor = (agentId: string) => privateTempFiles(join(hostAgentDir(d.dataDir, agentId), "tmp"));
  // One bridge per call site is cheap; the temp files go in the typing agent's own folder.
  const bridgeFor = (agentId: string) => createTmuxBridge({ runner, tempFile: tmpFor(agentId), sleep: (ms) => new Promise((r) => setTimeout(r, ms)), ...(d.cfg.tmux ? { tmux: d.cfg.tmux } : {}), ...(d.linked ? { sessionOf: d.linked } : {}) });
  const bridge = new Proxy({} as ReturnType<typeof createTmuxBridge>, { get: (_t, prop: string) => (agentId: string, ...rest: unknown[]) => (bridgeFor(agentId) as unknown as Record<string, (...a: unknown[]) => unknown>)[prop]!(agentId, ...rest) });
  const settings = (agentId: string) => writeHostSettings(hostAgentDir(d.dataDir, agentId), { node: d.cfg.node, ...(d.cfg.nodeArgs ? { nodeArgs: d.cfg.nodeArgs } : {}), preHook: hooks.pre, postHook: hooks.post });
  const inner = createHostSessions({
    bridge,
    launch(agentId) {
      const a = d.agent(agentId);
      if (!a || !d.enabled()) return undefined;
      // QA on 6077e4a2: every start (a turn, Restart, a crash restart) re-checks the hire folder rule; a folder hired before it starts nothing.
      if (d.folderRefusal?.(a.folder)) { d.audit("host.folder_refused", agentId, "the folder breaks the hire rule"); return undefined; }
      const dir = hostAgentDir(d.dataDir, agentId);
      const key = keys.issue(agentId); issued.add(agentId);
      seedClaudeConfig(join(dir, "config"), a.folder, key);
      const mcpConfigPath = d.mcpUrl ? writeHostMcpConfig(dir, { url: d.mcpUrl(), sessionKey: key, connectors: (d.connectors?.(agentId) ?? []).map((c) => c.server).filter(hostConnectorServer) }) : undefined;
      const pluginDir = writeHostSkills(dir, d.skills?.(agentId));
      const l = hostLaunch({ claude: d.cfg.claude, dir, settingsPath: settings(agentId), baseUrl: d.baseUrl(), sessionKey: key, model: a.model, hookUrl: d.hookUrl(), ...(mcpConfigPath ? { mcpConfigPath } : {}), ...(pluginDir ? { pluginDir } : {}) });
      return { folder: a.folder, command: l.command, env: l.env };
    },
    audit: (kind, agentId) => d.audit(kind, agentId),
    ...(d.linked ? { linked: (id: string) => d.linked!(id) !== undefined } : {}),
  });
  const sessions: HostSessions = {
    state: (id) => inner.state(id),
    async start(id) {
      // A session left by an earlier run has a key this run never made: end it, so the new one gets a key of its own.
      if (!d.linked?.(id) && !issued.has(id) && await bridge.alive(id)) await bridge.stop(id);
      return inner.start(id);
    },
    async stop(id) { await inner.stop(id); keys.revoke(id); issued.delete(id); },
    check: (id) => inner.check(id),
    known: () => inner.known(),
    // #195: the wrapper must pass the attention calls through, or host-provider's flag is a no-op in the real server.
    attention: (id) => inner.attention?.(id),
    flagAttention: (id, kind) => inner.flagAttention?.(id, kind),
    clearAttention: (id) => inner.clearAttention?.(id),
  };
  const turn: HostTurnDeps = {
    bridge,
    transcript: (agentId) => d.linked?.(agentId)
      ? readTranscript(d.claudeHome ?? join(homedir(), ".claude"), d.agent(agentId)?.folder) // a session the owner started keeps its transcript in their own Claude config
      : readTranscript(join(hostAgentDir(d.dataDir, agentId), "config")),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: () => Date.now(),
  };
  const turns = createHostTurns();
  const provider = createHostProvider({ sessions, turn, turns, enabled: d.enabled, freshSettings: (id) => { settings(id); } });
  const rules = anthropicRules();
  const tunnel: HostTunnelDeps = {
    keys,
    fetch: (...a) => fetch(...a),
    agent: (id) => { const a = d.agent(id); return a ? { hiredModel: a.model, rules, webAllowed: a.webAllowed } : undefined; },
    enabled: d.enabled,
    credential: d.credential,
    limiter: createModelLimiter(),
    cooldown: d.cooldown ?? createProviderCooldown(), cooldownKey: "",
    audit: d.modelAudit ? (id, detail, repeatKey) => d.modelAudit!(id, detail, repeatKey) : (id, detail) => d.audit("model.call", id, detail),
    ...(d.betaDropped ? { betaDropped: d.betaDropped } : {}),
  };
  const hook: HostHookDeps = { keys, turns, files: (id) => { const a = d.agent(id); return a ? { folder: a.folder, dataDir: d.dataDir } : undefined; }, enabled: d.enabled, isHost: (id) => d.agent(id) !== undefined, audit: (id, detail) => d.audit("host.tool", id, detail), ...(d.connectors ? { connectors: (id: string) => d.connectors!(id) } : {}) };
  return { tmux: { list: () => listTmuxSessions(runner, d.cfg.tmux) }, sessions, provider, tunnel, hook };
}
