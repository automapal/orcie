// The PreToolUse hook (D37 rule 1): the CLI runs it before every tool call, allowed or not, including its own Bash, Read, Write
// and web tools. It asks the agent service, which asks the server, and allows the call only on an explicit allow. Anything
// else denies: a refusal, a timeout, an unreachable service, a malformed reply or input, or a crash.
//
// Exit codes (the CLI's hook protocol): 0 with a JSON decision on stdout, or 2 to block with the reason on stderr. A crash
// would exit 1, which the CLI treats as non-blocking, so the managed-settings command maps every non-zero exit to 2.

const MAX_INPUT = 1024 * 1024;

function decide(decision: "allow" | "deny", reason: string): never {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: decision, permissionDecisionReason: reason } }));
  process.exit(0);
}
function block(reason: string): never {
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
  let input: { tool_name?: unknown; tool_input?: unknown; tool_use_id?: unknown };
  try { input = JSON.parse(await readStdin(timeoutMs)); } catch { block("the platform's tool check could not read the call"); }
  if (typeof input.tool_name !== "string" || input.tool_name.length === 0 || input.tool_name.length > 200) block("the platform's tool check could not read the call");
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), Math.max(deadline - Date.now(), 0));
  let reply: unknown;
  try {
    const r = await fetch(`http://127.0.0.1:${port}/decide`, {
      method: "POST", signal: ac.signal,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      // The call's id lets the service count it as in flight until PostToolUse, its tool_result, or the CLI's exit (D39 rule 4).
      body: JSON.stringify({ tool: input.tool_name, input: input.tool_input ?? null, ...(typeof input.tool_use_id === "string" && input.tool_use_id.length <= 200 ? { id: input.tool_use_id } : {}) }),
    });
    if (r.status !== 200) block("the platform refused this tool call");
    reply = await r.json();
  } catch { block("the platform's tool check did not answer"); } finally { clearTimeout(timer); }
  const d = reply as { allow?: unknown; reason?: unknown };
  if (d && typeof d === "object" && d.allow === true) decide("allow", "allowed by the platform");
  decide("deny", typeof d?.reason === "string" && d.reason.length <= 300 ? d.reason : "refused by the platform");
}

void main();
