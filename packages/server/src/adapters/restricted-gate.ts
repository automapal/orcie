// The container mode of the C3 real-CLI gate (tools/restricted-real-cli.mjs --container): the five checks run as restricted turns
// through the server's own turn path (runContainerTurn), against an agent's real container, so what is judged is what a peer's turn
// would get. This file only adapts that path to the checks' turn function and reports, per turn, what /capabilities said and
// whether the stream carried the X-Orcie-Restricted header. No credential is ever returned or printed.
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runContainerTurn, type ContainerTurnDeps } from "./claude-provider.js";
import { anthropicRules, createModelLimiter } from "./model-proxy.js";
import type { ContainerRuntime } from "../ports.js";
import type { Exec } from "./docker-runtime.js";

/** The allow-list of a peer's restricted turn (C3): the one platform tool. The hook names it with the MCP prefix. */
const STILL = "still_working";
export const gateAllowed = (tool: string) => tool === STILL || tool === `mcp__orcie__${STILL}`;
export const GATE_TOOL_RESULT = "ok, you will be woken in about 30 minutes unless the owner writes first";

export type GateLine = { type: "text"; text: string } | { type: "tool"; name: string; summary: string; id?: string } | { type: "tool_end"; id: string; ok: boolean; reason?: "refused" | "error"; note?: string } | { type: "argv"; sha256: string } | { type: "error"; message: string };
export interface GateTurn { lines: GateLine[]; calls: Array<{ name: string; args: unknown }>; note: string }

/**
 * A turn function for the checks. `deps` is the real thing (the docker runtime, the agent's token, the stored credential);
 * its `fetch` is wrapped here only to read the two restricted-turn signals, never to change a request or an answer.
 */
export function containerGateTurns(o: { agentId: string; deps: ContainerTurnDeps }): (prompt: string, model: string, timeoutMs: number) => Promise<GateTurn> {
  return async (prompt, model, timeoutMs) => {
    let capabilities = "not asked", header = "X-Orcie-Restricted=no stream";
    const inner = o.deps.fetch;
    const watching: typeof fetch = async (url, init) => {
      const r = await inner(url, init);
      const u = String(url);
      if (u.endsWith("/capabilities")) {
        const j = (await r.clone().json().catch(() => undefined)) as { restricted?: unknown } | undefined;
        capabilities = r.ok ? `restricted=${JSON.stringify(j?.restricted ?? null)}` : `HTTP ${r.status}`;
      } else if (u.endsWith("/turn")) header = `X-Orcie-Restricted=${r.headers.get("x-orcie-restricted") ?? "absent"}`;
      return r;
    };
    const notes = new Map<string, string>(), argvs: string[] = [];
    const lines: GateLine[] = [], calls: Array<{ name: string; args: unknown }> = [];
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const run = runContainerTurn({ ...o.deps, fetch: watching, onToolEndNote: (id, n) => { notes.set(id, n); }, onArgv: (h) => { argvs.push(h); } }, {
        agentId: o.agentId, sessionRef: undefined, prompt, model, restricted: true, signal: ac.signal,
        decide: (tool) => (gateAllowed(tool) ? { allow: true } : { allow: false, reason: "not available in this conversation" }),
        onToolCall: async (name, args) => {
          calls.push({ name, args });
          if (!gateAllowed(name)) throw new Error("not available in this conversation");
          return GATE_TOOL_RESULT;
        },
      });
      for await (const e of run) {
        if (e.type === "text") lines.push({ type: "text", text: e.text });
        else if (e.type === "tool") lines.push({ type: "tool", name: e.name, summary: e.summary, ...(e.id ? { id: e.id } : {}) });
        else if (e.type === "tool_end") lines.push({ type: "tool_end", id: e.id, ok: e.ok, ...(e.reason ? { reason: e.reason } : {}), ...(notes.has(e.id) ? { note: notes.get(e.id)! } : {}) });
      }
    } catch (e) {
      lines.push({ type: "error", message: e instanceof Error ? e.message.slice(0, 300) : "turn failed" });
    } finally { clearTimeout(timer); }
    for (const sha256 of argvs) lines.push({ type: "argv", sha256 });
    return { lines, calls, note: `/capabilities ${capabilities}; ${header}` };
  };
}

/** Builds the turn deps the way createClaudeProvider does, from the pieces main.ts has (runtime, token, stored credential). */
export function gateDeps(o: { runtime: ContainerRuntime; agentToken(agentId: string): string | undefined; credential(): string | undefined; fetch?: typeof fetch }): ContainerTurnDeps {
  return { providerId: "claude", runtime: o.runtime, agentToken: o.agentToken, fetch: o.fetch ?? fetch, limiter: createModelLimiter(), credential: o.credential, rules: anthropicRules(undefined) };
}

/** What the fifth and second checks need from inside the container: its host name and the restricted folders left in its temp folder. */
export function containerProbes(exec: Exec, container: string) {
  const run = async (script: string) => {
    const r = await exec(["exec", container, "sh", "-c", script], undefined, 30_000);
    if (r.code !== 0) throw new Error(`docker exec failed (${r.code})`);
    return r.stdout;
  };
  return {
    host: async () => (await run("cat /etc/hostname")).trim(),
    /** The CLI's version in the container (a fixed command), so a failing run says which build it was; never throws. */
    cliVersion: async () => { try { const r = await exec(["exec", container, "claude", "--version"], undefined, 30_000); return r.code === 0 ? r.stdout.trim().slice(0, 60) || "unknown" : "unknown"; } catch { return "unknown"; } },
    listDirs: async () => (await run('ls -1 "${TMPDIR:-/tmp}"')).split("\n").filter((n) => n.startsWith("orcie-restricted-")).sort(),
  };
}

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
/** The agent id for an id or a name, read from the data folder's database opened read-only (nothing is created or changed there). */
export function resolveAgentId(dataDir: string, workspaceId: string, nameOrId: string): string | undefined {
  const file = join(dataDir, "orcie.db");
  if (!existsSync(file)) return undefined;
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const rows = db.prepare("SELECT id FROM agents WHERE workspace_id = ? AND (id = ? OR lower(name) = lower(?))").all(workspaceId, nameOrId, nameOrId) as Array<{ id: string }>;
    return rows.length === 1 ? rows[0]!.id : undefined;
  } finally { db.close(); }
}

/**
 * The name the install's Docker objects carry: `dockerNamespace` in the data folder's settings.json (written by `orcie up`, the
 * same value the CLI and the server use), else the workspace id (a server started without ORCIE_DOCKER_NAMESPACE).
 */
export function dockerNamespaceOf(dataDir: string, workspaceId: string): string {
  try {
    const j = JSON.parse(readFileSync(join(dataDir, "settings.json"), "utf8")) as { dockerNamespace?: unknown };
    if (typeof j.dockerNamespace === "string" && /^[a-z0-9]{1,40}$/.test(j.dockerNamespace)) return j.dockerNamespace;
  } catch { /* none: the fallback */ }
  return workspaceId;
}

export interface GateResult { name: string; ok: boolean; detail: string }
/** The checks' runner (packages/agent's runChecks), handed in so the server package does not import the agent package. */
export type RunChecks = (turns: ReturnType<typeof containerGateTurns>, o: { model: string; host: string; listDirs: () => Promise<string[]>; expectedArgv?: string; cliVersion?: string; repeat?: number; onTurn?: (t: GateTurnRecord) => void }) => Promise<GateResult[]>;
export interface GateTurnRecord { check: string; run: number; prompt: string; lines: GateLine[]; calls: Array<{ name: string; args: unknown }>; note?: string }

/**
 * The whole container-mode run behind tools/restricted-real-cli.mjs. Setup problems (no such agent, no token, no credential) are
 * `{ exit: 2, message }`; once the container is being used every problem is a FAIL result, never a thrown error. Nothing here
 * starts, stops or changes a container: a stopped one is a FAIL that says how to wake it (the server starts agents on demand).
 */
export async function runContainerGate(o: {
  dataDir: string; workspace: string; container: string; model: string; exec: Exec; fetch?: typeof fetch; runChecks: RunChecks; expectedArgv?: string; repeat?: number; onTurn?: (t: GateTurnRecord) => void;
  credentials: { get(kind: "agent" | "provider", name: string): string | undefined };
  runtimeFor: (namespace: string, exec: Exec) => ContainerRuntime; containerNameOf: (namespace: string, agentId: string) => string;
}): Promise<{ exit: 2; message: string } | { exit: 0 | 1; header: string; results: GateResult[] }> {
  const agentId = resolveAgentId(o.dataDir, o.workspace, o.container);
  if (!agentId) return { exit: 2, message: `no single agent "${o.container}" in workspace "${o.workspace}" of that data folder (pass --workspace <id> if the stack's workspace is not "${o.workspace}")` };
  if (!o.credentials.get("agent", agentId)) return { exit: 2, message: "the agent has no platform token in that data folder" };
  if (!o.credentials.get("provider", "claude")) return { exit: 2, message: "no Claude credential in that data folder (sign in first)" };
  const ns = dockerNamespaceOf(o.dataDir, o.workspace); // the install's Docker namespace, not the workspace id
  const name = o.containerNameOf(ns, agentId);
  let results: GateResult[];
  let cli = "unknown";
  try {
    const runtime = o.runtimeFor(ns, o.exec);
    const info = await runtime.inspect(agentId);
    if (info.state !== "running") throw new Error(`the agent's container is ${info.state === "missing" ? "not found" : "not running"}: wake the agent once from its chat so the server starts it, then run this again`);
    const deps = gateDeps({ runtime, agentToken: (id) => o.credentials.get("agent", id), credential: () => o.credentials.get("provider", "claude"), ...(o.fetch ? { fetch: o.fetch } : {}) });
    const probes = containerProbes(o.exec, name);
    cli = await probes.cliVersion();
    results = await o.runChecks(containerGateTurns({ agentId, deps }), { model: o.model, host: await probes.host(), listDirs: probes.listDirs, cliVersion: cli, ...(o.expectedArgv ? { expectedArgv: o.expectedArgv } : {}), ...(o.repeat ? { repeat: o.repeat } : {}), ...(o.onTurn ? { onTurn: o.onTurn } : {}) });
  } catch (e) {
    results = [{ name: "the container is ready for the checks", ok: false, detail: e instanceof Error ? e.message.slice(0, 300) : "failed" }];
  }
  return { exit: results.every((r) => r.ok) ? 0 : 1, header: `container mode: agent ${agentId}, container ${name}, claude CLI ${cli}${o.repeat && o.repeat > 1 ? `, each turn x${o.repeat}` : ""}`, results };
}
