// The PostToolUse hook (D39 rule 4): tells the agent service that an allowed tool call has finished, so a `vault get` waiting for
// in-flight calls need not wait for the turn's stream or the CLI's exit. It decides nothing and never blocks: on any failure it
// exits 0 and the call counts as finished at its tool_result or the CLI's exit instead.

const MAX_INPUT = 1024 * 1024;
const done = () => process.exit(0);
process.on("uncaughtException", done);
process.on("unhandledRejection", done);

async function main() {
  const port = process.env["AGENT_PORT"], token = process.env["ORCIE_HOOK_TOKEN"];
  if (!port || !/^\d{2,5}$/.test(port) || !token) return done();
  const raw = await new Promise<string>((resolve) => {
    let size = 0; const parts: Buffer[] = [];
    const t = setTimeout(() => resolve(""), 2000);
    process.stdin.on("data", (c: Buffer) => { size += c.length; if (size <= MAX_INPUT) parts.push(c); });
    process.stdin.on("end", () => { clearTimeout(t); resolve(size > MAX_INPUT ? "" : Buffer.concat(parts).toString("utf8")); });
    process.stdin.on("error", () => { clearTimeout(t); resolve(""); });
  });
  let id: unknown;
  try { id = (JSON.parse(raw) as { tool_use_id?: unknown }).tool_use_id; } catch { return done(); }
  if (typeof id !== "string" || id.length === 0 || id.length > 200) return done();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 2000);
  try {
    await fetch(`http://127.0.0.1:${port}/posttool`, { method: "POST", signal: ac.signal, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ id }) });
  } catch { /* the stream or the exit will count it */ } finally { clearTimeout(timer); }
  done();
}

void main();
