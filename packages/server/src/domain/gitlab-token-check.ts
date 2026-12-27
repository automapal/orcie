// [automapal-orcie-be-3] D73 amendment (#1017): may a GitLab token (glpat-) go to an agent with sudo? Root in the agent's
// container can read whatever git's credential helper is given, so only a token that reaches little is allowed: a project or
// group access token (GitLab makes a bot user for each, a member of that one project or group only) with scopes no wider than
// read_repository, write_repository and read_api, plus api when the owner ticks it. A personal access token reaches everything its person
// can, so it is never allowed. glpat- is the prefix of all three kinds; only the GitLab server can tell them apart, so the server
// asks it: GET https://<host>/api/v4/personal_access_tokens/self (the token's own scopes, state and user id), then the user
// (GET /api/v4/user with the token, else GET /api/v4/users/:id with it, else without) for its bot flag and user name. Anything not clearly
// allowed fails closed, with a reason the owner can act on. Never logs or returns the token.
import { createHash } from "node:crypto";
import { GITLAB_API_SCOPE, GITLAB_SUDO_SCOPES, codeHostRepoPath, type GitlabSudoCheck } from "@orcie/contract";

export type GitlabCheckOutcome = Exclude<GitlabSudoCheck, "pending">;

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

const rec = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : undefined);

const MAX_BODY = 64 * 1024;
/** The user names GitLab gives a project or group token's bot user: project_<id>_bot, or since 16.x with a random suffix. */
const BOT_USERNAME = /^(project|group)_\d+_bot(_[0-9a-z]+)?\d*$/;

/** Why a request got no answer, from Node's error (fetch's TypeError, its cause, and the cause's cause). */
export type NoAnswer = "unreachable" | "certificate" | "no_https" | "proxy";
/** Node's codes for a certificate it doesn't trust: unknown or private CA, self-signed, expired, or for another name. */
const CERT_CODES = new Set(["DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "CERT_HAS_EXPIRED", "CERT_NOT_YET_VALID", "CERT_UNTRUSTED", "CERT_REJECTED", "CERT_SIGNATURE_FAILURE",
  "ERR_TLS_CERT_ALTNAME_INVALID", "HOSTNAME_MISMATCH", "INVALID_CA"]);
/** A TLS handshake answered with plain http: the port serves http only (OpenSSL's "wrong version number"). A bare EPROTO is any TLS failure, so only its message decides. */
const NO_TLS_CODES = new Set(["ERR_SSL_WRONG_VERSION_NUMBER", "ERR_SSL_PACKET_LENGTH_TOO_LONG", "ERR_SSL_HTTP_REQUEST"]);

export function noAnswerOf(err: unknown): NoAnswer {
  for (let e: unknown = err, i = 0; e && typeof e === "object" && i < 4; e = (e as { cause?: unknown }).cause, i++) {
    const code = (e as { code?: unknown }).code, msg = String((e as { message?: unknown }).message ?? "");
    if (typeof code === "string" && CERT_CODES.has(code)) return "certificate";
    if ((typeof code === "string" && NO_TLS_CODES.has(code)) || /wrong version number/i.test(msg)) return "no_https";
    if (/^Proxy response \(\d+\)/.test(msg)) return "proxy"; // Node's env proxy (NODE_USE_ENV_PROXY): the proxy refused the tunnel
  }
  return "unreachable";
}

/** GitLab's API answers JSON; an object at all (even {"message": "404 Not Found"}) is GitLab's, anything else (HTML) isn't. */
type Answer = { status: number; body?: unknown; json: boolean };

async function getJson(f: Fetch, url: string, token: string | undefined, timeoutMs: number): Promise<Answer | NoAnswer> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    // redirect "manual": a redirect never takes the token anywhere else. The url is always https (checkGitlabToken).
    const r = await f(url, { method: "GET", redirect: "manual", signal: ac.signal, headers: { accept: "application/json", ...(token ? { "private-token": token } : {}) } });
    if (r.status >= 300 && r.status < 400) return { status: r.status, json: false };
    const text = await r.text();
    if (text.length > MAX_BODY) return { status: r.status, json: false };
    try { const body = JSON.parse(text) as unknown; return { status: r.status, body, json: rec(body) !== undefined }; } catch { return { status: r.status, json: false }; }
  } catch (e) { return ac.signal.aborted ? "unreachable" : noAnswerOf(e); } finally { clearTimeout(timer); }
}

const ok = (a: Answer | NoAnswer): a is Answer => typeof a !== "string";

/**
 * [automapal-orcie-be-2] #190: GitLab refuses an expired or revoked token before any endpoint runs, with a 401 that says so
 * (API::APIGuard: {"error":"invalid_token","error_description":"Token has expired."}, or "Token has been revoked.", older
 * GitLab "Token was revoked. ..."). That is "inactive" (create a new one), not "rejected" (check you pasted it whole).
 */
function expiredOrRevoked(body: unknown): boolean {
  const b = rec(body), d = b?.["error_description"];
  return b?.["error"] === "invalid_token" && typeof d === "string" && /\b(expired|revoked)\b/i.test(d);
}

/** Whether this user is a project or group token's bot: GitLab says bot, and the user name is GitLab's for such a bot. */
function botVerdict(user: Record<string, unknown> | undefined, userId: number): "bot" | "person" | undefined {
  if (!user || user["id"] !== userId) return undefined;
  const name = typeof user["username"] === "string" ? user["username"] : "";
  if (user["bot"] === false) return "person";
  if (user["bot"] === true) return BOT_USERNAME.test(name) ? "bot" : "person"; // another kind of bot (a service account) reaches more
  return undefined;
}

/**
 * One check of a GitLab token against https://<host><path>/api/v4 (path: GitLab under a sub-path, ORCIE_GITLAB_PATHS). "ok", or
 * why not: "personal" (not a project or group token), "scopes" (wider than allowed, or fine-grained ones we can't judge),
 * "inactive" (revoked, or expired: GitLab's answer, or its 401 saying so), "rejected" (GitLab answered 401: the token is unknown), "unverified" (an answer
 * that doesn't show what we need, or a token not allowed to ask about itself). For a self-hosted GitLab (owner #1674), why there
 * was no usable answer: "certificate" (its certificate isn't trusted: a private CA or self-signed), "no_https" (the port speaks
 * plain http; the token is never sent over it), "proxy" (the proxy refused the tunnel), "redirect" (never followed: a sign-in
 * page, or GitLab under a sub-path), "not_gitlab" (not GitLab's API: an HTML page, a sign-in proxy, or a sub-path), else
 * "unreachable" (no answer, a timeout, a server error).
 */
export async function checkGitlabToken(o: GitlabCheckInput): Promise<GitlabCheckOutcome> {
  return (await checkGitlabTokenDetail(o)).outcome;
}

type GitlabCheckInput = { host: string; path?: string; token: string; allowApi: boolean; fetch: Fetch; now: () => number; timeoutMs?: number };

/**
 * #1704: checkGitlabToken, and on "ok" or "scopes" (#1264) the full path of the token's one project or group ("group/sub/project", lower case), so
 * an agent granted several GitLab tokens for one host is given the one for the repository git asks about. The bot's user name
 * holds the project or group id; GET /projects/:id (path_with_namespace) or /groups/:id (full_path), with the token, else
 * without. No path when GitLab doesn't show it: the entry's owner-set repo scope is used instead.
 */
export async function checkGitlabTokenDetail(o: GitlabCheckInput): Promise<{ outcome: GitlabCheckOutcome; path?: string }> {
  const r = await checkBot(o);
  // #1264: a token refused only for its scopes keeps its path too, to tell entries apart (never to give it to an agent with sudo).
  if ((r.outcome !== "ok" && r.outcome !== "scopes") || r.username === undefined) return { outcome: r.outcome };
  const m = /^(project|group)_(\d+)_bot/.exec(r.username);
  if (!m) return { outcome: r.outcome };
  const base = `https://${o.host}${o.path ?? ""}/api/v4`, t = o.timeoutMs ?? 10_000; // o.path was checked by checkBot
  const [url, field] = m[1] === "project" ? [`${base}/projects/${m[2]}`, "path_with_namespace"] : [`${base}/groups/${m[2]}`, "full_path"];
  for (const token of [o.token, undefined]) {
    const g = await getJson(o.fetch, url, token, t);
    const b = ok(g) && g.status === 200 ? rec(g.body) : undefined;
    if (!b || b["id"] !== Number(m[2])) continue;
    const path = codeHostRepoPath(b[field]);
    if (path !== undefined) return { outcome: r.outcome, path };
  }
  return { outcome: r.outcome };
}

async function checkBot(o: GitlabCheckInput): Promise<{ outcome: GitlabCheckOutcome; username?: string }> {
  const fail = (outcome: GitlabCheckOutcome) => ({ outcome });
  const path = o.path ?? "";
  if (path !== "" && !isGitlabPath(path)) return fail("unverified");
  const base = `https://${o.host}${path}/api/v4`; // always https: the token is never sent over plain http
  const t = o.timeoutMs ?? 10_000;
  const self = await getJson(o.fetch, `${base}/personal_access_tokens/self`, o.token, t);
  if (!ok(self)) return fail(self);
  if (self.status >= 300 && self.status < 400) return fail("redirect");
  if (self.status >= 500) return fail("unreachable");
  if (!self.json) return fail("not_gitlab");
  if (self.status === 401) return fail(expiredOrRevoked(self.body) ? "inactive" : "rejected");
  if (self.status === 403 || self.status === 404) return fail("unverified");
  if (self.status !== 200) return fail("unreachable");
  const s = rec(self.body);
  if (!s) return fail("unverified");
  if (s["revoked"] === true || s["active"] === false) return fail("inactive");
  if (typeof s["expires_at"] === "string" && s["expires_at"] !== "") {
    const exp = Date.parse(s["expires_at"].length === 10 ? `${s["expires_at"]}T23:59:59Z` : s["expires_at"]);
    if (!Number.isFinite(exp)) return fail("unverified");
    if (exp < o.now()) return fail("inactive");
  }
  if (s["active"] !== true) return fail("unverified");
  const scopes = s["scopes"];
  if (!Array.isArray(scopes) || scopes.length === 0 || !scopes.every((x) => typeof x === "string")) return fail("unverified");
  const allowed = new Set<string>([...GITLAB_SUDO_SCOPES, ...(o.allowApi ? [GITLAB_API_SCOPE] : [])]);
  // #1264: wrong scopes are refused, but the bot is still looked up, so its project or group path is known and two tokens for
  // one host can be told apart (the outcome stays "scopes" whatever the lookup finds; only a bot's user name comes with it).
  const badScopes = !(scopes as string[]).every((x) => allowed.has(x))
    || (Array.isArray(s["granular_scopes"]) ? s["granular_scopes"].length > 0 : s["granular_scopes"] != null);
  const userId = s["user_id"];
  if (typeof userId !== "number" || !Number.isInteger(userId) || userId <= 0) return fail(badScopes ? "scopes" : "unverified");
  // The token's own user first, then its user page. /personal_access_tokens/self takes a token of any scope, but these two need
  // read_api (or api): a repository-only token gets 403 and ends "unverified" unless the server shows the user page unsigned.
  const me = await getJson(o.fetch, `${base}/user`, o.token, t);
  let user = ok(me) && me.status === 200 ? rec(me.body) : undefined;
  let verdict = botVerdict(user, userId);
  if (verdict === undefined) {
    for (const token of [o.token, undefined]) {
      const u = await getJson(o.fetch, `${base}/users/${userId}`, token, t);
      user = ok(u) && u.status === 200 ? rec(u.body) : undefined;
      verdict = botVerdict(user, userId);
      if (verdict !== undefined) break;
    }
  }
  if (badScopes) return verdict === "bot" ? { outcome: "scopes", username: user!["username"] as string } : fail("scopes");
  if (verdict === "person") return fail("personal");
  return verdict === "bot" ? { outcome: "ok", username: user!["username"] as string } : fail("unverified");
}

/** A sub-path GitLab is served under (https://host/gitlab): segments of letters, digits and ._~- only, never "." or "..". */
export const isGitlabPath = (p: string): boolean => /^(\/[A-Za-z0-9._~-]{1,64}){1,8}$/.test(p) && !p.split("/").some((x) => x === "." || x === "..");

/**
 * ORCIE_GITLAB_PATHS (owner #1674): which self-hosted GitLab is under a sub-path, as host=path pairs split by commas or spaces,
 * e.g. "git.example.com=/gitlab,10.1.2.3:8443=/code". Only a path: the scheme (https) and host are never changed by it.
 * Throws on a bad pair, so a typo stops the server instead of checking the wrong address.
 */
export function parseGitlabPaths(raw: string | undefined, isHost: (h: string) => boolean): ReadonlyMap<string, string> {
  const m = new Map<string, string>();
  for (const pair of (raw ?? "").split(/[\s,]+/).filter(Boolean)) {
    const i = pair.indexOf("=");
    const host = pair.slice(0, i).toLowerCase(), path = pair.slice(i + 1).replace(/\/+$/, "");
    if (i <= 0 || !isHost(host) || !isGitlabPath(path)) throw new Error(`ORCIE_GITLAB_PATHS: "${pair}" is not host=/path (like git.example.com=/gitlab)`);
    m.set(host, path);
  }
  return m;
}

/** How long a check holds; past that the token is refused ("pending") until a new check passes. */
export const GITLAB_CHECK_TTL_MS = 60 * 60_000;

export interface GitlabChecks {
  /** The last check of this entry, if it is for this token, host and api choice and still fresh; else "pending". Synchronous: git's helper can't wait. */
  status(entryId: string, host: string, secret: string, allowApi: boolean): GitlabSudoCheck;
  /** Checks now (one check per entry at a time) and keeps the result. */
  check(entryId: string, host: string, secret: string, allowApi: boolean): Promise<GitlabCheckOutcome>;
  /** status, and starts a new check when it is "pending" (none yet, or out of date). */
  ensure(entryId: string, host: string, secret: string, allowApi: boolean): GitlabSudoCheck;
  forget(entryId: string): void;
  /** #1704: the project's or group's path from the last check, when status is "ok" or "scopes" (#1264) for this token; else undefined. */
  path(entryId: string, host: string, secret: string, allowApi: boolean): string | undefined;
}

export function createGitlabChecks(o: { fetch: Fetch; now: () => number; paths?: ReadonlyMap<string, string>; ttlMs?: number; timeoutMs?: number; onResult?: (entryId: string, host: string, outcome: GitlabCheckOutcome) => void }): GitlabChecks {
  const ttl = o.ttlMs ?? GITLAB_CHECK_TTL_MS;
  // By entry id: a hash of what was checked (never the token itself), the outcome and when.
  const done = new Map<string, { key: string; outcome: GitlabCheckOutcome; at: number; path?: string }>();
  const running = new Map<string, { key: string; p: Promise<GitlabCheckOutcome> }>();
  const pathOf = (host: string) => o.paths?.get(host.toLowerCase()) ?? "";
  const keyOf = (host: string, secret: string, allowApi: boolean) => createHash("sha256").update(`${host}\0${pathOf(host)}\0${allowApi ? 1 : 0}\0${secret}`).digest("hex");
  const status = (id: string, host: string, secret: string, allowApi: boolean): GitlabSudoCheck => {
    const d = done.get(id);
    return d && d.key === keyOf(host, secret, allowApi) && o.now() - d.at < ttl ? d.outcome : "pending";
  };
  const check = (id: string, host: string, secret: string, allowApi: boolean): Promise<GitlabCheckOutcome> => {
    const key = keyOf(host, secret, allowApi);
    const r = running.get(id);
    if (r && r.key === key) return r.p;
    const p = checkGitlabTokenDetail({ host, path: pathOf(host), token: secret, allowApi, fetch: o.fetch, now: o.now, ...(o.timeoutMs !== undefined ? { timeoutMs: o.timeoutMs } : {}) })
      .catch((): { outcome: GitlabCheckOutcome; path?: string } => ({ outcome: "unverified" }))
      .then(({ outcome, path }) => {
        if (running.get(id)?.p === p) running.delete(id);
        done.set(id, { key, outcome, at: o.now(), ...(path !== undefined ? { path } : {}) });
        o.onResult?.(id, host, outcome);
        return outcome;
      });
    running.set(id, { key, p });
    return p;
  };
  return {
    status, check,
    ensure(id, host, secret, allowApi) {
      const s = status(id, host, secret, allowApi);
      if (s === "pending") void check(id, host, secret, allowApi);
      return s;
    },
    forget(id) { done.delete(id); running.delete(id); },
    path(id, host, secret, allowApi) {
      const s = status(id, host, secret, allowApi);
      return s === "ok" || s === "scopes" ? done.get(id)?.path : undefined;
    },
  };
}
