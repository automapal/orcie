// The BeforeTool hook for Gemini agents (D103, the same rule as pretool-hook.ts for Claude and Codex): the CLI runs it before every
// tool call; it asks the agent service, which asks the server, and allows the call only on an explicit allow. Anything else blocks:
// a refusal, a timeout, an unreachable service, a malformed reply or input, or a crash.
//
// The CLI's hook protocol (0.73, measured): stdin has {tool_name, tool_input, mcp_context: {server_name, tool_name}}; a block is
// exit 2 with the reason on stderr (or {"decision":"deny"} on stdout, which this also prints). Exit 1 and other codes do not block,
// so the image's settings run this under `|| exit 2`. An MCP tool arrives as mcp_<server>_<tool>; it is asked about as the platform
// names it everywhere else, mcp__<server>__<tool>.

const MAX_INPUT = 1024 * 1024;
const NAME = /^[A-Za-z0-9_-]{1,64}$/;

/** The platform's name of the call: mcp__<server>__<tool> for an MCP tool, the CLI's own name otherwise (those are all refused). */
export function platformToolName(input: { tool_name?: unknown; mcp_context?: unknown }): string | undefined {
  const mc = input.mcp_context;
  if (typeof mc === "object" && mc !== null) {
    const { server_name: s, tool_name: t } = mc as { server_name?: unknown; tool_name?: unknown };
    if (typeof s === "string" && typeof t === "string" && NAME.test(s) && NAME.test(t)) return `mcp__${s}__${t}`;
    return undefined; // an MCP call we can't name is not allowed
  }
  return typeof input.tool_name === "string" && input.tool_name.length > 0 && input.tool_name.length <= 200 ? input.tool_name : undefined;
}

function allow(): never { process.stdout.write(JSON.stringify({ decision: "allow", reason: "allowed by the platform" })); process.exit(0); }
function block(reason: string): never {
  process.stdout.write(JSON.stringify({ decision: "deny", reason }));
  process.stderr.write(`${reason}\n`);
  process.exit(2);
}
process.on("uncaughtException", () => block("the platform's tool check failed"));
process.on("unhandledRejection", () => block("the platform's tool check failed"));

async function readStdin(timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0; const parts: Buffer[] = [];
    const t = setTimeout(() => reject(new Error("timeout")), timeoutMs);
    process.stdin.on("data", (c: Buffer) => { size += c.length; if (size > MAX_INPUT) { clearTimeout(t); reject(new Error("too large")); } else parts.push(c); });
    process.stdin.on("end", () => { clearTimeout(t); resolve(Buffer.concat(parts).toString("utf8")); });
    process.stdin.on("error", (e) => { clearTimeout(t); reject(e); });
  });
}

async function main() {
  const timeoutMs = Math.min(Math.max(Number(process.env["ORCIE_HOOK_TIMEOUT_MS"] ?? 20_000) || 20_000, 50), 20_000); const deadline = Date.now() + timeoutMs; // one budget for read + decide, under the CLI's 30 s hook timeout (Codex fails open past it)
  const port = process.env["AGENT_PORT"], token = process.env["ORCIE_HOOK_TOKEN"];
  if (!port || !/^\d{2,5}$/.test(port) || !token) block("the platform's tool check is not available in this run");
  let input: { tool_name?: unknown; tool_input?: unknown; mcp_context?: unknown };
  try { input = JSON.parse(await readStdin(timeoutMs)); } catch { block("the platform's tool check could not read the call"); }
  const tool = platformToolName(input);
  if (!tool) block("the platform's tool check could not read the call");
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), Math.max(deadline - Date.now(), 0));
  let reply: unknown;
  try {
    const r = await fetch(`http://127.0.0.1:${port}/decide`, {
      method: "POST", signal: ac.signal,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ tool, input: input.tool_input ?? null }),
    });
    if (r.status !== 200) block("the platform refused this tool call");
    reply = await r.json();
  } catch { block("the platform's tool check did not answer"); } finally { clearTimeout(timer); }
  const d = reply as { allow?: unknown; reason?: unknown };
  if (d && typeof d === "object" && d.allow === true) allow();
  block(typeof d?.reason === "string" && d.reason.length <= 300 ? d.reason : "refused by the platform");
}

if (process.argv[1]?.endsWith("gemini-hook.js")) void main();
