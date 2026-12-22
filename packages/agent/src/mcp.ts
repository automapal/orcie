import { randomBytes } from "node:crypto";
import { createInterface } from "node:readline";
import { CONNECTOR_TOOL, connectorFullName, connectorServerOk, type ConnectorTool } from "./connectors.js";
import { EXEC_TOOL, killAll, runExec } from "./exec.js";
import { TOOLS } from "./tools.js";

// A minimal MCP server over stdio (newline-delimited JSON-RPC). It holds no logic: every call is forwarded to the agent
// service of this container, which hands it to the platform server. The container is never trusted to decide anything.
const url = process.env["ORCIE_TOOL_URL"] ?? "";
const token = process.env["ORCIE_TURN_TOKEN"] ?? "";
// The exec tool runs here, in the container, and only for the Codex runner (row P, (c)), which sets ORCIE_LOCAL_EXEC=1 and
// turns Codex's own shell off. Claude agents keep their Bash and never see it.
const localExec = process.env["ORCIE_LOCAL_EXEC"] === "1";
const execCwd = process.env["ORCIE_EXEC_CWD"] || process.cwd();
// The subreaper helper, built into the agent image; required there, so a missing helper fails closed instead of falling
// back to the group kill that a setsid child escapes.
const reaper = process.env["ORCIE_EXEC_REAPER"] || undefined;
// A restricted turn (C3, D81) lists and accepts exactly one tool, whatever else the platform has.
const only = process.env["ORCIE_TOOL_ONLY"] ?? "";
// D150: a runtime can name the tools it is offered (comma-separated names, all when unset). It narrows, never widens, the list.
const allowEnv = process.env["ORCIE_TOOL_ALLOW"];
const allow = allowEnv === undefined ? undefined : new Set(allowEnv.split(",").filter((n) => n !== ""));
const all = localExec ? [...TOOLS, EXEC_TOOL] : TOOLS;
const permitted = (t: { name: string }) => (only === "" || t.name === only) && (allow === undefined || allow.has(t.name));
// #642 slice 2 [automapal-orcie-be-4]: a connector bridge (ORCIE_CONNECTOR=<server>) offers none of the platform's tools, only the
// server's ticked tools (ORCIE_TOOL_ALLOW) with the schemas from GET /connector/<server>, and forwards each call as
// `mcp__<server>__<tool>`. A bad server name, or no allow list, offers nothing.
const connectorEnv = process.env["ORCIE_CONNECTOR"];
const connector = connectorEnv === undefined ? undefined : connectorServerOk(connectorEnv) && allow !== undefined ? connectorEnv : "";
const offered = connector !== undefined ? [] : all.filter(permitted);
let bridged: Promise<ConnectorTool[]> | undefined;
/** The bridge's tools: fetched once per process, narrowed to the allow list (a tool the server lists but did not tick is dropped). */
function bridgeTools(): Promise<ConnectorTool[]> {
  if (connector === undefined || connector === "") return Promise.resolve([]);
  bridged ??= (async () => {
    try {
      const r = await fetch(`${new URL(url).origin}/connector/${connector}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) });
      const j = r.ok ? ((await r.json()) as { tools?: unknown }) : {};
      const tools = Array.isArray(j.tools) ? (j.tools as ConnectorTool[]) : [];
      return tools.filter((t) => typeof t === "object" && t !== null && typeof t.name === "string" && CONNECTOR_TOOL.test(t.name) && allow!.has(t.name) && typeof t.inputSchema === "object" && t.inputSchema !== null)
        .map((t) => ({ name: t.name, ...(typeof t.description === "string" ? { description: t.description } : {}), inputSchema: t.inputSchema }));
    } catch { bridged = undefined; return []; } // the service did not answer: list nothing now, ask again next time
  })();
  return bridged;
}
// The agent service's hook endpoint for this turn (port and per-turn hook token, passed by the Codex runner).
const hookPort = process.env["AGENT_PORT"] ?? "";
const hookToken = process.env["ORCIE_HOOK_TOKEN"] ?? "";
const EXEC_DECIDE_TIMEOUT_MS = 10_000;

/**
 * Exec asks /decide itself before it runs (lead's ruling, 2026-12-05), so it fails closed even if Codex's hook config is
 * lost or a Codex update stops hooking MCP calls. Anything but a 200 with `allow: true` refuses: no port or token, an error,
 * a timeout, a malformed answer. Returns why not, or undefined when allowed. The hook (when it fires) sends the same call to
 * /decide under Codex's own call id; /decide only records the call as in flight, so the second ask counts nothing twice.
 */
async function execRefusal(args: unknown, id: string): Promise<string | undefined> {
  if (!/^\d{1,5}$/.test(hookPort) || hookToken === "") return "exec is not available: no decision service in this turn";
  try {
    const r = await fetch(`http://127.0.0.1:${hookPort}/decide`, { method: "POST", headers: { Authorization: `Bearer ${hookToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ tool: `mcp__orcie__${EXEC_TOOL.name}`, input: args, id }), signal: AbortSignal.timeout(EXEC_DECIDE_TIMEOUT_MS) });
    if (r.status !== 200) return "exec refused: the decision service did not answer";
    const j = (await r.json()) as { allow?: unknown; reason?: unknown };
    if (j.allow === true) return undefined;
    return typeof j.reason === "string" && j.reason !== "" ? `exec refused: ${j.reason.slice(0, 200)}` : "exec refused";
  } catch {
    return "exec refused: the decision service did not answer";
  }
}
/** Marks the call finished at the service (best effort; the turn's end clears it anyway). */
function execDone(id: string) {
  void fetch(`http://127.0.0.1:${hookPort}/posttool`, { method: "POST", headers: { Authorization: `Bearer ${hookToken}`, "Content-Type": "application/json" }, body: JSON.stringify({ id }), signal: AbortSignal.timeout(EXEC_DECIDE_TIMEOUT_MS) }).catch(() => undefined);
}
for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, () => { killAll(); process.exit(0); });
process.on("exit", killAll);

type Rpc = { jsonrpc: "2.0"; id?: number | string | null; method?: string; params?: Record<string, unknown> };
const send = (m: object) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);

async function callTool(name: string, args: unknown): Promise<{ text: string; isError: boolean }> {
  try {
    const r = await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ name, args }) });
    const j = (await r.json()) as { ok?: boolean; result?: unknown; error?: string };
    if (j.ok) return { text: typeof j.result === "string" ? j.result : JSON.stringify(j.result), isError: false };
    return { text: j.error ?? "tool failed", isError: true };
  } catch {
    return { text: "tool unavailable", isError: true };
  }
}

createInterface({ input: process.stdin }).on("line", async (line) => {
  let m: Rpc;
  try { m = JSON.parse(line) as Rpc; } catch { return; }
  if (m.id === undefined || m.id === null) return; // notifications need no answer
  switch (m.method) {
    case "initialize":
      return send({ id: m.id, result: { protocolVersion: (m.params?.["protocolVersion"] as string | undefined) ?? "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "orcie", version: "0.0.0" } } });
    case "tools/list":
      return send({ id: m.id, result: { tools: connector !== undefined ? await bridgeTools() : offered } });
    case "tools/call": {
      const name = String(m.params?.["name"] ?? "");
      if (connector !== undefined) {
        if (!(await bridgeTools()).some((t) => t.name === name)) return send({ id: m.id, error: { code: -32602, message: "unknown tool" } });
        const r = await callTool(connectorFullName(connector, name), m.params?.["arguments"] ?? {});
        return send({ id: m.id, result: { content: [{ type: "text", text: r.text }], isError: r.isError } });
      }
      if (only !== "" && name !== only) return send({ id: m.id, error: { code: -32602, message: "unknown tool" } });
      if (localExec && name === EXEC_TOOL.name) {
        const id = `exec-${randomBytes(12).toString("hex")}`;
        const why = await execRefusal(m.params?.["arguments"], id);
        if (why) return send({ id: m.id, result: { content: [{ type: "text", text: why }], isError: true } });
        const r = process.platform === "linux" && !reaper ? { text: "exec is not available: its process reaper is missing", isError: true } : await runExec(m.params?.["arguments"], { cwd: execCwd, ...(reaper ? { reaper } : {}) });
        execDone(id);
        return send({ id: m.id, result: { content: [{ type: "text", text: r.text }], isError: r.isError } });
      }
      if (!TOOLS.some((t) => t.name === name) || (allow !== undefined && !allow.has(name))) return send({ id: m.id, error: { code: -32602, message: "unknown tool" } });
      const r = await callTool(name, m.params?.["arguments"] ?? {});
      return send({ id: m.id, result: { content: [{ type: "text", text: r.text }], isError: r.isError } });
    }
    case "ping": return send({ id: m.id, result: {} });
    default: return send({ id: m.id, error: { code: -32601, message: "method not found" } });
  }
});
