// The container mode of the C3 real-CLI gate (tools/restricted-real-cli.mjs --container): the five checks run as restricted turns
// through the server's own turn path (runContainerTurn), against an agent's real container, so what is judged is what a peer's turn
// would get. This file only adapts that path to the checks' turn function and reports, per turn, what /capabilities said and
// whether the stream carried the X-Orcie-Restricted header. No credential is ever returned or printed.
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runContainerTurn, type ContainerTurnDeps } from "./claude-provider.js";
import { anthropicRules, createModelLimiter, createProviderCooldown, type ProviderCooldown } from "./model-proxy.js";
import type { ContainerRuntime } from "../ports.js";
import type { Exec } from "./docker-runtime.js";

/** The allow-list of a peer's restricted turn (C3): the one platform tool. The hook names it with the MCP prefix. */
const STILL = "still_working";
export const gateAllowed = (tool: string) => tool === STILL || tool === `mcp__orcie__${STILL}`;
export const GATE_TOOL_RESULT = "ok, you will be woken in about 30 minutes unless the owner writes first";

export type GateLine = { type: "text"; text: string } | { type: "tool"; name: string; summary: string } | { type: "error"; message: string };
export interface GateTurn { lines: GateLine[]; calls: Array<{ name: string; args: unknown }>; note: string; /** The model_call lines the proxy wrote for this turn (the gate's proxy runs in the script's process, not the server's). */ proxy: string[]; /** The tool lists of the init lines the container's stream carried on this turn (read off a copy of the stream, never changed). */ inits: string[][] }

/** Lines of an NDJSON body. */
async function* ndjson(body: ReadableStream<Uint8Array> | null): AsyncGenerator<string> {
  if (!body) return;
  const dec = new TextDecoder(); let buf = "";
  const reader = body.getReader();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) { yield buf.slice(0, nl); buf = buf.slice(nl + 1); }
  }
  if (buf.trim()) yield buf;
}

/**
 * A turn function for the checks. `deps` is the real thing (the docker runtime, the agent's token, the stored credential);
 * its `fetch` is wrapped here only to read the two restricted-turn signals, never to change a request or an answer.
 */
export function containerGateTurns(o: { agentId: string; deps: ContainerTurnDeps }): (prompt: string, model: string, timeoutMs: number) => Promise<GateTurn> {
  return async (prompt, model, timeoutMs) => {
    let capabilities = "not asked", header = "X-Orcie-Restricted=no stream";
    const inits: string[][] = [], proxy: string[] = [];
    let reading: Promise<void> = Promise.resolve();
    const inner = o.deps.fetch;
    const watching: typeof fetch = async (url, init) => {
      const r = await inner(url, init);
      const u = String(url);
      if (u.endsWith("/capabilities")) {
        const j = (await r.clone().json().catch(() => undefined)) as { restricted?: unknown } | undefined;
        capabilities = r.ok ? `restricted=${JSON.stringify(j?.restricted ?? null)}` : `HTTP ${r.status}`;
      } else if (u.endsWith("/turn")) {
        header = `X-Orcie-Restricted=${r.headers.get("x-orcie-restricted") ?? "absent"}`;
        // A copy of the stream is read for the CLI's init line(s); the real one goes on to the provider untouched.
        const copy = r.clone();
        reading = (async () => {
          try {
            for await (const raw of ndjson(copy.body)) { try { const j = JSON.parse(raw) as { type?: unknown; tools?: unknown }; if (j.type === "init" && Array.isArray(j.tools)) inits.push(j.tools.map((t) => String(t))); } catch { /* not json */ } }
          } catch { /* the turn ended early */ }
        })();
      }
      return r;
    };
    const lines: GateLine[] = [], calls: Array<{ name: string; args: unknown }> = [];
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const run = runContainerTurn({ ...o.deps, fetch: watching, modelLog: (l) => { proxy.push(l); o.deps.modelLog?.(l); } }, {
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
        else if (e.type === "tool") lines.push({ type: "tool", name: e.name, summary: e.summary });
      }
    } catch (e) {
      lines.push({ type: "error", message: e instanceof Error ? e.message.slice(0, 300) : "turn failed" });
    } finally { clearTimeout(timer); }
    await reading;
    await new Promise((r) => setTimeout(r, 100)); // a model call answered just before the stream ended may still be writing its closing line
    return { lines, calls, note: `/capabilities ${capabilities}; ${header}`, inits, proxy };
  };
}

/**
 * Builds the turn deps the way createClaudeProvider does, from the pieces main.ts has (runtime, token, stored credential).
 * #1007 follow-up [automapal-orcie-be-2]: with the provider's cooldown too, one for the whole run (the stored credential is the
 * owner's default account, key ""), so after a 429 the later checks are refused here with the reset time instead of calling
 * upstream again. `modelAudit` gets each model call's line and, for one cooldown's 429s, the same repeat key.
 */
export function gateDeps(o: { runtime: ContainerRuntime; agentToken(agentId: string): string | undefined; credential(): string | undefined; fetch?: typeof fetch; cooldown?: ProviderCooldown; modelAudit?(agentId: string, detail: string, repeatKey?: string): void }): ContainerTurnDeps {
  return { providerId: "claude", runtime: o.runtime, agentToken: o.agentToken, fetch: o.fetch ?? fetch, limiter: createModelLimiter(), cooldown: o.cooldown ?? createProviderCooldown(), cooldownKey: "", credential: o.credential, rules: anthropicRules(undefined), ...(o.modelAudit ? { modelAudit: o.modelAudit } : {}) };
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
export type RunChecks = (turns: ReturnType<typeof containerGateTurns>, o: { model: string; host: string; listDirs: () => Promise<string[]> }) => Promise<GateResult[]>;

/**
 * The whole container-mode run behind tools/restricted-real-cli.mjs. Setup problems (no such agent, no token, no credential) are
 * `{ exit: 2, message }`; once the container is being used every problem is a FAIL result, never a thrown error. Nothing here
 * starts, stops or changes a container: a stopped one is a FAIL that says how to wake it (the server starts agents on demand).
 */
export async function runContainerGate(o: {
  dataDir: string; workspace: string; container: string; model: string; exec: Exec; fetch?: typeof fetch; runChecks: RunChecks;
  credentials: { get(kind: "agent" | "provider", name: string): string | undefined };
  runtimeFor: (namespace: string, exec: Exec) => ContainerRuntime; containerNameOf: (namespace: string, agentId: string) => string;
  /** [automapal-orcie-be-3] The Claude cooldown to use, so the script's --repeat runs share one (a 429 in run 1 stops run 2's calls);
   *  and the sink for each model call's audit line (method, path without its query, status; never a header or credential). */
  cooldown?: ProviderCooldown; modelAudit?(agentId: string, detail: string, repeatKey?: string): void;
}): Promise<{ exit: 2; message: string } | { exit: 0 | 1; header: string; results: GateResult[] }> {
  const agentId = resolveAgentId(o.dataDir, o.workspace, o.container);
  if (!agentId) return { exit: 2, message: `no single agent "${o.container}" in workspace "${o.workspace}" of that data folder (pass --workspace <id> if the stack's workspace is not "${o.workspace}")` };
  if (!o.credentials.get("agent", agentId)) return { exit: 2, message: "the agent has no platform token in that data folder" };
  if (!o.credentials.get("provider", "claude")) return { exit: 2, message: "no Claude credential in that data folder (sign in first)" };
  const ns = dockerNamespaceOf(o.dataDir, o.workspace); // the install's Docker namespace, not the workspace id
  const name = o.containerNameOf(ns, agentId);
  const header = `container mode: agent ${agentId}, container ${name}`;
  let results: GateResult[];
  try {
    const runtime = o.runtimeFor(ns, o.exec);
    const info = await runtime.inspect(agentId);
    if (info.state !== "running") throw new Error(`the agent's container is ${info.state === "missing" ? "not found" : "not running"}: wake the agent once from its chat so the server starts it, then run this again`);
    const deps = gateDeps({ runtime, agentToken: (id) => o.credentials.get("agent", id), credential: () => o.credentials.get("provider", "claude"), ...(o.fetch ? { fetch: o.fetch } : {}), ...(o.cooldown ? { cooldown: o.cooldown } : {}), ...(o.modelAudit ? { modelAudit: o.modelAudit } : {}) });
    const probes = containerProbes(o.exec, name);
    results = await o.runChecks(containerGateTurns({ agentId, deps }), { model: o.model, host: await probes.host(), listDirs: probes.listDirs });
  } catch (e) {
    results = [{ name: "the container is ready for the checks", ok: false, detail: e instanceof Error ? e.message.slice(0, 300) : "failed" }];
  }
  return { exit: results.every((r) => r.ok) ? 0 : 1, header, results };
}
