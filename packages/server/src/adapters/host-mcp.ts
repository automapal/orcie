// D114 slice 2b: Orcie's own tools for host agents, as an MCP server over HTTP. Author: automapal-backend-dev.
// Claude Code on the Mac reaches it through the --mcp-config file Orcie writes at each start (host-tmux writeHostMcpConfig), on
// the loopback listener only, with the session's own tunnel key. It speaks the streamable-HTTP transport's plain JSON answers
// (no event stream, no session id): initialize, tools/list, tools/call and ping.
//   - Any request needs a key of a running host agent, the switch on and the agent still a host agent.
//   - tools/list offers exactly the mcp__orcie__ tools on HOST_TOOLS (HOST_MCP_TOOLS), never vault, hiring, files or browser.
//   - tools/call runs only inside an Orcie turn of that agent, through the turn's own tool handler: the same decision (taint,
//     guests, the vault lockdown), redaction and per-turn limits as a container agent's call. The PreToolUse hook asks
//     /host-hook/decide first as well; this endpoint does not rely on it.
//   - #642 [automapal-orcie-be-4]: each connector the agent has ticked tools of gets its own entry, `/host-mcp/c/<server>` (one
//     MCP server per connector, as the Codex and Gemini bridges are). tools/list names only that connector's ticked tools;
//     tools/call needs an Orcie turn the router offered the tool to (an allowed provider, not restricted, ticked at the turn's
//     start), and runs through the turn's handler as `mcp__<server>__<tool>`, where the router checks it is still ticked, taints
//     the turn, redacts the output and audits connector.called.
import type { ConnectorTools } from "../ports.js";
import type { HostHookDeps } from "./host-hook.js";
import { HOST_TOOLS, hostConnectorServer } from "./host-hook.js";
import { HOST_MCP_TOOLS } from "./host-mcp-tools.js";

const OFFERED = HOST_MCP_TOOLS.filter((t) => HOST_TOOLS.includes(`mcp__orcie__${t.name}`));

type Id = string | number;
export interface HostMcpAnswer { status: number; body?: unknown }

const err = (id: Id | null, code: number, message: string) => ({ jsonrpc: "2.0", id, error: { code, message } });
const ok = (id: Id, result: unknown) => ({ jsonrpc: "2.0", id, result });
const text = (id: Id, t: string, isError: boolean) => ok(id, { content: [{ type: "text", text: t }], isError });

/**
 * One JSON-RPC message from Claude Code. `key` is the bearer it sent; `server` is the connector of a `/host-mcp/c/<server>` entry
 * (undefined: Orcie's own tools). Never throws.
 */
export async function hostMcpHandle(d: HostHookDeps, key: string | undefined, body: unknown, server?: string): Promise<HostMcpAnswer> {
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
  if (server !== undefined && !hostConnectorServer(server)) return { status: 200, body: err(id, -32002, "no such connector") };
  const params = (typeof m["params"] === "object" && m["params"] !== null && !Array.isArray(m["params"]) ? m["params"] : {}) as Record<string, unknown>;
  switch (method) {
    case "initialize": {
      const v = params["protocolVersion"];
      return { status: 200, body: ok(id, { protocolVersion: typeof v === "string" && v.length <= 40 ? v : "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: server ?? "orcie", version: "0.0.0" } }) };
    }
    case "ping": return { status: 200, body: ok(id, {}) };
    case "tools/list": return { status: 200, body: ok(id, { tools: server === undefined ? OFFERED : listing(d, agentId, server) }) };
    case "tools/call": {
      if (server !== undefined) return connectorCall(d, agentId, server, id, params);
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

/** A connector's ticked tools now, as MCP tool entries. */
function listing(d: HostHookDeps, agentId: string, server: string) {
  let c: ConnectorTools; try { c = d.connectors?.(agentId) ?? []; } catch { c = []; }
  return (c.find((s) => s.server === server)?.tools ?? []).map((t) => ({ name: t.name, ...(t.description !== undefined ? { description: t.description } : {}), inputSchema: t.inputSchema }));
}

async function connectorCall(d: HostHookDeps, agentId: string, server: string, id: Id, params: Record<string, unknown>): Promise<HostMcpAnswer> {
  const name = params["name"];
  const full = typeof name === "string" && name.length <= 64 ? `mcp__${server}__${name}` : undefined;
  const turn = d.turns.current(agentId);
  if (!turn || !turn.call) {
    d.audit(agentId, `refused mcp ${server}.${typeof name === "string" ? name.slice(0, 80) : "?"}: no Orcie turn`);
    return { status: 200, body: text(id, "tools run only inside an Orcie turn", true) };
  }
  if (full === undefined || !turn.connectors.has(full)) {
    d.audit(agentId, `refused mcp ${server}.${typeof name === "string" ? name.slice(0, 80) : "?"}: not offered this turn`);
    return { status: 200, body: err(id, -32602, "unknown tool") };
  }
  const args = params["arguments"] ?? {};
  try { return { status: 200, body: text(id, await turn.call(full, args), false) }; } catch (e) {
    return { status: 200, body: text(id, e instanceof Error ? e.message.slice(0, 300) : "tool failed", true) };
  }
}
