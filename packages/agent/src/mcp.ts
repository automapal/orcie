import { createInterface } from "node:readline";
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
const offered = localExec ? [...TOOLS, EXEC_TOOL] : TOOLS;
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
      return send({ id: m.id, result: { tools: offered } });
    case "tools/call": {
      const name = String(m.params?.["name"] ?? "");
      if (localExec && name === EXEC_TOOL.name) {
        const r = process.platform === "linux" && !reaper ? { text: "exec is not available: its process reaper is missing", isError: true } : await runExec(m.params?.["arguments"], { cwd: execCwd, ...(reaper ? { reaper } : {}) });
        return send({ id: m.id, result: { content: [{ type: "text", text: r.text }], isError: r.isError } });
      }
      if (!TOOLS.some((t) => t.name === name)) return send({ id: m.id, error: { code: -32602, message: "unknown tool" } });
      const r = await callTool(name, m.params?.["arguments"] ?? {});
      return send({ id: m.id, result: { content: [{ type: "text", text: r.text }], isError: r.isError } });
    }
    case "ping": return send({ id: m.id, result: {} });
    default: return send({ id: m.id, error: { code: -32601, message: "method not found" } });
  }
});
