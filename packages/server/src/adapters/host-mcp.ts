// D114 slice 2b: Orcie's own tools for host agents, as an MCP server over HTTP. Author: automapal-backend-dev.
// Claude Code on the Mac reaches it through the --mcp-config file Orcie writes at each start (host-tmux writeHostMcpConfig), on
// the loopback listener only, with the session's own tunnel key. It speaks the streamable-HTTP transport's plain JSON answers
// (no event stream, no session id): initialize, tools/list, tools/call and ping.
//   - Any request needs a key of a running host agent, the switch on and the agent still a host agent.
//   - tools/list offers exactly the mcp__orcie__ tools on HOST_TOOLS (HOST_MCP_TOOLS), never vault, hiring, files or browser.
//   - tools/call runs only inside an Orcie turn of that agent, through the turn's own tool handler: the same decision (taint,
//     guests, the vault lockdown), redaction and per-turn limits as a container agent's call. The PreToolUse hook asks
//     /host-hook/decide first as well; this endpoint does not rely on it.
import type { HostHookDeps } from "./host-hook.js";
import { HOST_TOOLS } from "./host-hook.js";
import { HOST_MCP_TOOLS } from "./host-mcp-tools.js";

const OFFERED = HOST_MCP_TOOLS.filter((t) => HOST_TOOLS.includes(`mcp__orcie__${t.name}`));

type Id = string | number;
export interface HostMcpAnswer { status: number; body?: unknown }

const err = (id: Id | null, code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });
const ok = (id: Id, result: unknown) => ({ jsonrpc: "2.0", id, result });
const text = (id: Id, t: string, isError: boolean) => ok(id, { content: [{ type: "text", text: t }], isError });

/** One JSON-RPC message from Claude Code. `key` is the bearer it sent. Never throws. */
export async function hostMcpHandle(d: HostHookDeps, key: string | undefined, body: unknown): Promise<HostMcpAnswer> {
  const agentId = key ? d.keys.who(key) : undefined;
  if (!agentId) return { status: 401, body: err(null, -32001, "not a key of a running host agent") };
  if (typeof body !== "object" || body === null || Array.isArray(body)) return { status: 400, body: err(null, -32600, "one JSON-RPC request per call") };
  const m = body as Record<string, unknown>;
  const method = m["method"];
  const id = m["id"];
  if (m["jsonrpc"] !== "2.0" || typeof method !== "string") return { status: 400, body: err(null, -32600, "not a JSON-RPC request") };
  // A notification (initialized, cancelled) needs no answer.
  if (id === undefined) return { status: 202 };
  if (!(typeof id === "string" && id.length <= 200) && !(typeof id === "number" && Number.isFinite(id))) return { status: 400, body: err(null, -32600, "bad request id") };
  if (!d.enabled()) return { status: 200, body: err(id, -32002, "host agents are turned off in Settings") };
  if (!d.isHost(agentId)) return { status: 200, body: err(id, -32002, "this agent is not a host agent") };
  const params = (typeof m["params"] === "object" && m["params"] !== null && !Array.isArray(m["params"]) ? m["params"] : {}) as Record<string, unknown>;
  switch (method) {
    case "initialize": {
      const v = params["protocolVersion"];
      return { status: 200, body: ok(id, { protocolVersion: typeof v === "string" && v.length <= 40 ? v : "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "orcie", version: "0.0.0" } }) };
    }
    case "ping": return { status: 200, body: ok(id, {}) };
    case "tools/list": return { status: 200, body: ok(id, { tools: OFFERED }) };
    case "tools/call": {
      const name = params["name"];
      if (typeof name !== "string" || !OFFERED.some((t) => t.name === name)) {
        d.audit(agentId, `refused mcp ${typeof name === "string" ? name.slice(0, 80) : "?"}: not offered`);
        return { status: 200, body: err(id, -32602, "unknown tool") };
      }
      const turn = d.turns.current(agentId);
      if (!turn || !turn.call) {
        d.audit(agentId, `refused mcp__orcie__${name}: no Orcie turn`);
        return { status: 200, body: text(id, "tools run only inside an Orcie turn", true) };
      }
      const args = params["arguments"] ?? {};
      try { return { status: 200, body: text(id, await turn.call(name, args), false) }; } catch (e) {
        return { status: 200, body: text(id, e instanceof Error ? e.message.slice(0, 300) : "tool failed", true) };
      }
    }
    default: return { status: 200, body: err(id, -32601, "method not found") };
  }
}
