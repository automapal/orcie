// git's credential helper for the code-host credential (D66), installed root-owned as /usr/local/bin/git-credential-orcie and
// named in the image's /etc/gitconfig. git runs it as `git-credential-orcie get` with key=value lines on stdin; for an https
// host it asks the agent service (with the running turn's hook token, which git inherits from the CLI's Bash), and the service
// asks the server on the turn's own stream. The server answers only if the owner granted this agent a code-host entry for that
// host. No answer, no grant, no running turn, any error: it prints nothing on stdout and exits 0, so git's authentication simply
// fails; when the server refused, it says why on stderr (#1017), which git shows, so the agent's turn can tell the owner.
// `store` and `erase` do nothing: the token is never written anywhere in the container.

const MAX_INPUT = 64 * 1024;
const TIMEOUT_MS = 12_000;
// #1017: a host name or an IPv4 address, then an optional :port; the same pattern as CODE_HOST_PATTERN in @orcie/contract
// (packages/contract/src/vault.ts), which this package doesn't depend on (test/git-credential.test.ts checks they match).
export const HOST = /^((?![0-9.]+(:|$))[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?)+|((25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])\.){3}(25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9]))(:([1-9][0-9]{0,3}|[1-5][0-9]{4}|6[0-4][0-9]{3}|65[0-4][0-9]{2}|655[0-2][0-9]|6553[0-5]))?$/;
/** #1017: a server refusal's code, e.g. "not_granted" or "token_scope:personal". Never holds a secret or the agent's text. */
export const REFUSAL = /^[a-z_]{1,32}(:[a-z_]{1,32})?$/;
/** #1264: an entry named in an "ambiguous" refusal: its service name (the proto's VaultEntryCreate.service pattern), at most 5. */
export const ENTRY_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._@+-]{0,63}$/;
export const ENTRIES_MAX = 5;
/** The entry names the server sent with a refusal, when they are all plain service names; otherwise none. */
export function entryNames(v: unknown): string[] | undefined {
  if (!Array.isArray(v) || v.length === 0 || v.length > ENTRIES_MAX || !v.every((n) => typeof n === "string" && ENTRY_NAME.test(n))) return undefined;
  return v as string[];
}
/** #1704: a repository path as git sends it with credential.useHttpPath (e.g. "group/repo.git"); checked again by the server. */
export const REPO_PATH = /^[A-Za-z0-9._-]{1,100}(\/[A-Za-z0-9._-]{1,100}){0,19}\/?$/;
/** #1704: a path git may send: REPO_PATH, at most 1024 characters, and no "." or ".." segment. */
export function plainRepoPath(p: unknown): p is string {
  return typeof p === "string" && p.length <= 1024 && REPO_PATH.test(p) && !p.split("/").some((s) => s === "." || s === "..");
}

const REASONS: Record<string, string> = {
  not_granted: "the owner has not granted this agent a code-host credential for this host (Passwords page)",
  ambiguous: "several code-host entries for this host are granted to this agent and none fits this repository better than the others (nor has a more specific grant prefix); the owner must give each a repository path (Passwords page) or remove one",
  no_match: "the code-host entries for this host granted to this agent are for other repositories",
  bad_path: "the repository path git sent is not a plain repository path",
  tainted: "this turn read untrusted content, so no credential is given in it",
  agent_tainted: "another turn of this agent read untrusted content and is still running, so no credential is given until it ends",
  vault_off: "the vault is not switched on", vault_closed: "the vault can't be opened", unreadable: "the entry can't be read",
  hr: "the HR agent never gets a code-host credential", not_container: "this agent doesn't run in an agent container",
  token_scope: "this agent has sudo, and the token is not one D73 allows for an agent with sudo",
  "token_scope:not_allowed": "this agent has sudo, and only a GitHub fine-grained token (github.com) or a GitLab project or group token may go to it",
  "token_scope:pending": "this agent has sudo, and the server has not checked this GitLab token yet; try again in a minute",
  "token_scope:personal": "this agent has sudo, and the GitLab token is a personal one; the owner must use a project or group access token",
  "token_scope:scopes": "this agent has sudo, and the GitLab token's scopes are wider than read_repository/write_repository/read_api",
  "token_scope:inactive": "this agent has sudo, and the GitLab token is revoked or expired",
  "token_scope:rejected": "this agent has sudo, and GitLab does not accept the token",
  "token_scope:unreachable": "this agent has sudo, and the server could not reach the GitLab API to check the token",
  "token_scope:unverified": "this agent has sudo, and GitLab's answer did not show a project or group token",
  "token_scope:certificate": "this agent has sudo, and the server does not trust the GitLab server's https certificate (a private CA or self-signed); the owner can add the CA file",
  "token_scope:no_https": "this agent has sudo, and the GitLab server answers only plain http; the token is never sent over http",
  "token_scope:proxy": "this agent has sudo, and the server's https proxy refused the connection to GitLab",
  "token_scope:redirect": "this agent has sudo, and the GitLab API answered with a redirect (a sign-in page, or GitLab under a sub-path)",
  "token_scope:not_gitlab": "this agent has sudo, and the server's GitLab address did not answer as a GitLab API (a sign-in page, or a sub-path)",
};

/** #1264: several entries for the host and no repository path to choose by (gh, or git without credential.useHttpPath). */
const AMBIGUOUS_NO_PATH = "several code-host entries for this host are granted to this agent, none by a more specific grant prefix, and this ask named no repository to choose by (gh asks for the host only); use git for this repository, or the owner must leave this agent only one entry for this host or grant one by a more specific prefix (Passwords page)";

/** The line git shows (it passes a helper's stderr through) when the server gives no credential, so the turn can say why. */
/** #1264: `entries` are the tied entries' names; `withPath`: false when the ask had no repository path (gh asks for the host only). */
export function refusalMessage(host: string, reason: unknown, o: { entries?: unknown; withPath?: boolean } = {}): string {
  const code = typeof reason === "string" && REFUSAL.test(reason) ? reason : "";
  const why = code === "ambiguous" && o.withPath === false ? AMBIGUOUS_NO_PATH
    : REASONS[code] ?? (code.startsWith("token_scope") ? REASONS["token_scope"] : code ? `refused (${code})` : "refused");
  const names = code === "ambiguous" ? entryNames(o.entries) : undefined;
  return `orcie: no code-host credential for ${host}: ${why}${names ? `; the matching entries: ${names.map((n) => `"${n}"`).join(", ")}` : ""}\n`;
}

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

/** #1704: the repository path git sent (credential.useHttpPath), or undefined when it sent none or one the server would refuse. */
export function credentialPath(input: Record<string, string>): string | undefined {
  const p = input["path"];
  return plainRepoPath(p) ? p : undefined;
}

/** The host to ask for, or undefined: https only, a host name or IPv4 address with an optional :port (#1017), no user-info. */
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
  const input = parseCredentialInput(await readStdin());
  const host = credentialHost(input);
  const path = credentialPath(input);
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
      body: JSON.stringify(path === undefined ? { host } : { host, path }),
    });
    if (r.status === 404) {
      const b = (await r.json().catch(() => ({}))) as { reason?: unknown; entries?: unknown };
      process.stderr.write(refusalMessage(host, b.reason, { entries: b.entries, withPath: path !== undefined }));
      return;
    }
    if (r.status !== 200) return;
    const c = (await r.json()) as { username?: unknown; password?: unknown };
    if (typeof c.username !== "string" || typeof c.password !== "string" || /[\0\r\n]/.test(c.username + c.password)) return;
    process.stdout.write(`username=${c.username}\npassword=${c.password}\n`);
  } catch { /* nothing: git's authentication fails */ } finally { clearTimeout(timer); }
}

// Run only as the helper itself, not when a test imports the parsers.
if (process.argv[1] && /git-credential(\.js)?$|git-credential-orcie$/.test(process.argv[1])) void main().catch(() => undefined);
