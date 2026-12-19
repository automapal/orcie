// git's credential helper for the code-host credential (D66), installed root-owned as /usr/local/bin/git-credential-orcie and
// named in the image's /etc/gitconfig. git runs it as `git-credential-orcie get` with key=value lines on stdin; for an https
// host it asks the agent service (with the running turn's hook token, which git inherits from the CLI's Bash), and the service
// asks the server on the turn's own stream. The server answers only if the owner granted this agent a code-host entry for that
// host. No answer, no grant, no running turn, any error: it prints nothing and exits 0, so git's authentication simply fails.
// `store` and `erase` do nothing: the token is never written anywhere in the container.

const MAX_INPUT = 64 * 1024;
const TIMEOUT_MS = 12_000;
const HOST = /^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?)+$/;

/** git's key=value lines, up to the first empty line. Unknown keys are ignored. */
export function parseCredentialInput(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const l = line.replace(/\r$/, "");
    if (l === "") break;
    const i = l.indexOf("=");
    if (i > 0) out[l.slice(0, i)] = l.slice(i + 1);
  }
  return out;
}

/** The host to ask for, or undefined: https only, a plain host name (no port, no user-info). */
export function credentialHost(input: Record<string, string>): string | undefined {
  if (input["protocol"] !== "https") return undefined;
  const host = (input["host"] ?? "").toLowerCase();
  return host.length <= 253 && HOST.test(host) ? host : undefined;
}

async function readStdin(): Promise<string> {
  const parts: Buffer[] = []; let size = 0;
  for await (const c of process.stdin as AsyncIterable<Buffer>) { size += c.length; if (size > MAX_INPUT) break; parts.push(c); }
  return Buffer.concat(parts).toString("utf8");
}

async function main(): Promise<void> {
  if (process.argv[2] !== "get") return;
  const host = credentialHost(parseCredentialInput(await readStdin()));
  // DSH's subprocess scrub drops any name matching KEY|PASSWORD|SECRET|TOKEN from children, its terminal bash included; the
  // dsh runner sets the same turn token under this alias so the helper still finds it there.
  const port = process.env["AGENT_PORT"] ?? "";
  const token = process.env["ORCIE_HOOK_TOKEN"] || process.env["ORCIE_HOOK_TICKET"] || "";
  if (!host || !/^\d{2,5}$/.test(port) || token.length < 16) return;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(`http://127.0.0.1:${port}/credential`, {
      method: "POST", signal: ac.signal,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ host }),
    });
    if (r.status !== 200) return;
    const c = (await r.json()) as { username?: unknown; password?: unknown };
    if (typeof c.username !== "string" || typeof c.password !== "string" || /[\0\r\n]/.test(c.username + c.password)) return;
    process.stdout.write(`username=${c.username}\npassword=${c.password}\n`);
  } catch { /* nothing: git's authentication fails */ } finally { clearTimeout(timer); }
}

// Run only as the helper itself, not when a test imports the parsers.
if (process.argv[1] && /git-credential(\.js)?$|git-credential-orcie$/.test(process.argv[1])) void main().catch(() => undefined);
