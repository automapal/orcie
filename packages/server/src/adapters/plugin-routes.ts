// #1440 slice 4: a plugin's hooks and its sign-in, mounted through route-registry.ts (docs/design/plugin-host.md §4, §7, §10 item 4).
// Author: automapal-orcie-be-4.
//
// Hooks. `POST /plugins/<id>/hook/<path>` reaches the plugin as `hook.request {path, headers, body}` (body as base64) and answers with
// its `{status, body?}` (a 3xx is refused: a hook sets no headers). Only an enabled plugin's own manifest paths are mounted: anything else is a 404, with no call. The body is capped
// at the entry's `maxBody` (64 KB by default, 1 MB at most; 413 past it). Hooks carry no Orcie session: Cookie, Authorization and the
// hop-by-hop and proxy headers are stripped before the plugin sees the request. A reply is served as data only (nosniff, a sandboxing
// CSP, no-store). Every call audits `plugin.hook <id> <path> <status>`.
//
// Sign-in. For a `signin` entry the host builds an adapter implementing the IdentityProvider port (`pluginSigninProvider`). The port is
// stubbed here (`IdentityProviderPort`) until the pilot user's PR lands; it is the smallest shape core needs: `begin` and `complete`.
// Core owns every step that touches the browser: `GET /plugins/<id>/signin/start` makes a one-use `state` (10 minutes, bound to this
// browser by an HttpOnly cookie), asks the plugin for its URL and checks it (https, port 443, no userinfo, host in the granted `net`).
// `GET /plugins/<id>/signin/callback` checks and spends the `state` before the plugin is called (a missing, reused, expired, other-plugin
// or other-browser `state` never reaches it), then `signin.complete {query}` returns `{sub, tenant?, email?, name?, groups?}`, which core
// checks and hands to `signedIn` (people, 2FA, the session and its cookie). Without the owner's `people: ["link"]` grant the sign-in is refused.
// The plugin gets `signin.linked {id, sub, personRef}`, with the sub it returned so it can map its user to the person, and never a
// cookie. Audit: `plugin.signin <id> ok` or `<id> refused <code>`, never the sub, the email or the name. Every plugin call has a 10 s timeout.
//
// Refusals (d1632 §4) [automapal-orcie-be-3]. `signin.complete` may answer `{error: "<code>", message?: {en?, "zh-CN"?}}` instead: the
// code (`^[a-z][a-z0-9_]{0,31}$`, else `bad_reply`) is audited, the message never is. Each text is plain, trimmed, stripped of control,
// direction and zero-width characters and cut at 200 characters; other locales are dropped. The callback lands on `/?signin=failed&outcome=<id>`: a one-use
// id (2 minutes, in memory) the page trades on `GET /api/auth/signin-outcome/:id` for `{source, code, message?}`, so the text is never
// in a URL, a cookie or a log. A throw, a timeout or a malformed reply stays a core code with core's own text.
//
// Cookies (D1660 §1, slice 5) [automapal-orcie-be-4]. Plugins never set cookies: nothing a plugin answers becomes a response header,
// and core's own cookies (the session, the state cookie) are the only ones set. A reply that tries anyway (`headers` with a
// Set-Cookie, or a cookie field on `hook.request`, `signin.begin` or `signin.complete`) is served without it and audits
// `plugin.cookie_dropped <id>` once per plugin per boot. Per-person state belongs on the personRef.
//
// The server and plugin-host wiring (the live plugin list, `call`) follows be's slice 2 (#1478); this module takes them as inputs.
import type { IncomingMessage, ServerResponse } from "node:http";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { PLUGIN_UNSAFE_TEXT, type RoutePolicy, type SigninOutcomeView } from "@orcie/contract";
import type { AuditLog } from "../ports.js";
import type { RouteRegistry } from "../route-registry.js";
import { httpsHost } from "../domain/vault-egress.js";
import { GROUP_MAX_LEN, GROUPS_MAX } from "../domain/group-roles.js";

export const PLUGIN_ROUTES: readonly RoutePolicy[] = [
  { method: "POST", pattern: "/plugins/:id/hook/:path", access: "public" },
  // #1662 slice 2 (d1662 §3.4) [automapal-orcie-be-2]: a chat channel's hook, keyed per binding.
  { method: "POST", pattern: "/plugins/:id/hook/:path/:key", access: "public" },
  { method: "GET", pattern: "/plugins/:id/signin/start", access: "public" },
  { method: "GET", pattern: "/plugins/:id/signin/callback", access: "public" },
];

export const PLUGIN_ROUTE_LIMITS = {
  timeoutMs: 10_000,
  hookDefaultBody: 64 * 1024,
  hookMaxBody: 1024 * 1024,
  replyMaxBytes: 1024 * 1024,
  stateTtlMs: 10 * 60_000,
  stateMax: 1000,
  /** Open sign-ins per client; a client's oldest is dropped past it. */
  statePerClient: 5,
  /** d1632 §4: how long a plugin's refusal waits for the sign-in page, and how many wait at once (the oldest gives way). */
  outcomeTtlMs: 2 * 60_000,
  outcomeMax: 1000,
  /** The longest refusal text per locale, in characters; a longer one is cut and ends in "…". */
  refusalMaxChars: 200,
} as const;

export const PLUGIN_ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const HOOK_PATH = /^[A-Za-z0-9_-]{1,64}$/;
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const validId = (id: string) => id.length >= 2 && id.length <= 32 && PLUGIN_ID.test(id);

/** What the host knows of one installed plugin: the approved ports and grants, and its RPC channel. */
export interface MountedPlugin {
  readonly id: string;
  readonly enabled: boolean;
  readonly ports: {
    readonly signin?: ReadonlyArray<{ readonly id: string; readonly label: string }>;
    readonly hooks?: ReadonlyArray<{ readonly path: string; readonly maxBody?: number }>;
  };
  /** The granted outbound hosts (§5). */
  readonly net: readonly string[];
  /** The granted `people` permissions; `"link"` allows a sign-in to link an identity to a person. */
  readonly people: readonly string[];
  call(method: string, params: unknown): Promise<unknown>;
  /** A notification (no reply). Falls back to `call` with the reply ignored. */
  notify?(method: string, params: unknown): void;
}

/** `tenant` (#1632 §2) is absent from a plugin built on the SDK before it existed; its link then has tenant `""`. */
export interface SigninIdentity {
  readonly sub: string; readonly tenant?: string; readonly email?: string; readonly name?: string;
  /** #1632 slice 4 [automapal-orcie-be-4]: the IdP's groups, opaque to core: plain text of 1-128 characters, deduped, at most 50. */
  readonly groups?: readonly string[];
}

/**
 * The IdentityProvider port, stubbed until the pilot user's PR lands (§10 item 4). A plugin's `signin` entry implements it through
 * `pluginSigninProvider`. Core makes `state` and `redirect`; the provider never sees a cookie.
 */
export interface IdentityProviderPort {
  /** `<pluginId>--<signinId>`, the same namespacing as a notify channel (§4). */
  readonly id: string;
  readonly label: string;
  begin(a: { state: string; redirect: string }): Promise<{ url: string }>;
  complete(a: { query: string }): Promise<SigninIdentity>;
  /** Tells the plugin which person `sub` was linked to. */
  linked(a: { sub: string; personRef: string }): void;
}

export const PLUGIN_PORT_CODES = ["timeout", "plugin_error", "bad_reply", "bad_url", "not_https", "bad_port", "userinfo", "host_not_granted", "bad_identity"] as const;
export type PluginPortCode = (typeof PLUGIN_PORT_CODES)[number];
export class PluginPortError extends Error {
  constructor(readonly code: PluginPortCode) { super(code); this.name = "PluginPortError"; }
}
/** The refusal texts a plugin may give (d1632 §4), per locale. */
export type RefusalTexts = NonNullable<SigninOutcomeView["message"]>;
/** d1632 §4 [automapal-orcie-be-3]: `signin.complete` answered `{error, message?}`: the plugin refused this sign-in on purpose. */
export class PluginRefusal extends Error {
  constructor(readonly code: string, readonly texts: RefusalTexts | undefined) { super(code); this.name = "PluginRefusal"; }
}
export const REFUSAL_CODE = /^[a-z][a-z0-9_]{0,31}$/;
const REFUSAL_LOCALES = ["en", "zh-CN"] as const;
// [automapal-orcie-be-3] Control, bidi and zero-width characters (a U+202E would flip the text on the sign-in page).
const UNSAFE = new RegExp(PLUGIN_UNSAFE_TEXT.source, "gu");
/** One refusal text as shown: plain text, control, direction and zero-width characters stripped, trimmed, cut at 200 characters with "…". Empty: undefined. */
export function refusalText(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const t = v.slice(0, 4096).replace(UNSAFE, "").trim();
  if (!t) return undefined;
  const chars = [...t];
  const max = PLUGIN_ROUTE_LIMITS.refusalMaxChars;
  return chars.length <= max ? t : `${chars.slice(0, max - 1).join("").trimEnd()}…`;
}
/** A refusal reply's `message`: the known locales' texts, the rest dropped; undefined when none is left (or it is not an object). */
export function refusalTexts(v: unknown): RefusalTexts | undefined {
  if (!isObj(v)) return undefined;
  const out: { en?: string; "zh-CN"?: string } = {};
  for (const l of REFUSAL_LOCALES) { const t = refusalText(v[l]); if (t !== undefined) out[l] = t; }
  return Object.keys(out).length ? out : undefined;
}

async function callWithTimeout(p: MountedPlugin, method: string, params: unknown, ms: number): Promise<unknown> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new PluginPortError("timeout")), ms); });
  try {
    return await Promise.race([Promise.resolve().then(() => p.call(method, params)), timeout]);
  } catch (e) {
    throw e instanceof PluginPortError ? e : new PluginPortError("plugin_error");
  } finally { clearTimeout(timer); }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const text = (v: unknown, max: number) => typeof v === "string" && v.length > 0 && v.length <= max && !CONTROL.test(v);

/** The `begin` URL check (§4): https on 443, no userinfo, and the host one of the plugin's granted `net` hosts. */
export function checkSigninUrl(url: unknown, net: readonly string[]): PluginPortCode | undefined {
  if (typeof url !== "string" || url.length > 4096) return "bad_url";
  let u: URL;
  try { u = new URL(url); } catch { return "bad_url"; }
  if (u.protocol !== "https:") return "not_https";
  if (u.username !== "" || u.password !== "") return "userinfo";
  if (u.port !== "" && u.port !== "443") return "bad_port";
  const host = httpsHost(url);
  if (!host || !net.includes(host)) return "host_not_granted";
  return undefined;
}

/**
 * #1633 [automapal-orcie-be-4] (d1632-signin-plugins.md §3, §5): a plugin reports who signed in, never what they may do. Core picks
 * the role (member or viewer) and its keys, so a reply that names a role or permission keys is refused, not quietly dropped.
 */
const ROLE_CLAIMS = ["role", "roles", "perms", "permissions"] as const;
const noRoleClaim = (r: unknown): unknown => {
  if (isObj(r) && ROLE_CLAIMS.some((k) => Object.prototype.hasOwnProperty.call(r, k))) throw new PluginPortError("bad_identity");
  return r;
};

const COOKIE_FIELD = /^(set-?cookies?|cookies?)$/i;
/** D1660 §1: whether a plugin reply tries to set a cookie (top-level cookie fields, or a Set-Cookie / Cookie in its `headers`). */
export function replyCarriesCookie(r: unknown): boolean {
  if (!isObj(r)) return false;
  for (const [k, v] of Object.entries(r)) {
    if (COOKIE_FIELD.test(k)) return true;
    if (/^headers$/i.test(k) && isObj(v) && Object.keys(v).some((h) => COOKIE_FIELD.test(h))) return true;
  }
  return false;
}

/** The adapter the host builds for a `register {port: "signin", id, label}` (§4). */
export function pluginSigninProvider(p: MountedPlugin, entry: { id: string; label: string }, timeoutMs: number = PLUGIN_ROUTE_LIMITS.timeoutMs, onCookie?: () => void): IdentityProviderPort {
  const seen = (r: unknown) => { if (onCookie && replyCarriesCookie(r)) onCookie(); return r; };
  return {
    id: `${p.id}--${entry.id}`,
    label: entry.label,
    async begin({ state, redirect }) {
      const r = seen(await callWithTimeout(p, "signin.begin", { id: entry.id, state, redirect }, timeoutMs));
      if (!isObj(r)) throw new PluginPortError("bad_reply");
      const bad = checkSigninUrl(r["url"], p.net);
      if (bad) throw new PluginPortError(bad);
      return { url: r["url"] as string };
    },
    async complete({ query }) {
      const r = noRoleClaim(seen(await callWithTimeout(p, "signin.complete", { id: entry.id, query }, timeoutMs)));
      // d1632 §4: a refusal on purpose. A code core can't use is a malformed reply (core's code, core's text).
      if (isObj(r) && "error" in r) {
        const code = r["error"];
        if (typeof code !== "string" || !REFUSAL_CODE.test(code)) throw new PluginPortError("bad_reply");
        throw new PluginRefusal(code, refusalTexts(r["message"]));
      }
      if (!isObj(r) || !text(r["sub"], 255)) throw new PluginPortError("bad_identity");
      const email = r["email"], name = r["name"], tenant = r["tenant"];
      if (tenant !== undefined && !(typeof tenant === "string" && /^[\x21-\x7e]{1,255}$/.test(tenant))) throw new PluginPortError("bad_identity");
      if (email !== undefined && !(text(email, 254) && /^[^\s@]+@[^\s@]+$/.test(email as string))) throw new PluginPortError("bad_identity");
      if (name !== undefined && !text(name, 200)) throw new PluginPortError("bad_identity");
      // #1632 slice 4 [automapal-orcie-be-4]: a bad entry is dropped, not fatal (IdPs send odd groups); a groups field that is not a list is.
      const rawGroups = r["groups"];
      if (rawGroups !== undefined && !Array.isArray(rawGroups)) throw new PluginPortError("bad_identity");
      const groups = rawGroups === undefined ? undefined : [...new Set(rawGroups.filter((g): g is string => text(g, GROUP_MAX_LEN)))].slice(0, GROUPS_MAX);
      return { sub: r["sub"] as string, ...(tenant !== undefined ? { tenant: tenant as string } : {}), ...(email !== undefined ? { email: email as string } : {}), ...(name !== undefined ? { name: name as string } : {}), ...(groups !== undefined ? { groups } : {}) };
    },
    linked({ sub, personRef }) {
      const params = { id: entry.id, sub, personRef };
      try {
        if (p.notify) p.notify("signin.linked", params);
        else void Promise.resolve().then(() => p.call("signin.linked", params)).catch(() => undefined);
      } catch { /* a notification never fails the sign-in */ }
    },
  };
}

/** Core's half of a plugin sign-in: find or link the person, the second factor, the session and its cookie. */
export type SignedIn = (a: { pluginId: string; signinId: string; identity: SigninIdentity; req: IncomingMessage; res: ServerResponse; joinHash?: string }) =>
  Promise<{ ok: true; personRef?: string; personId?: string } | { ok: false; code: string }>;

export interface PluginRoutesOptions {
  /** PLUGIN_ROUTES are registered here; it throws if they clash with a route already in it. */
  readonly registry: RouteRegistry;
  /** Every installed plugin (enabled or not). */
  plugins(): readonly MountedPlugin[];
  readonly audit: AuditLog;
  /** The address the browser is on, such as `https://orcie.example`, for the callback the IdP sends it back to. */
  origin(req: IncomingMessage): string;
  readonly signedIn: SignedIn;
  /** Secure on the sign-in cookie: fixed, or per request (the server: on its https listeners). */
  readonly secureCookies?: boolean | ((req: IncomingMessage) => boolean);
  /** Who is asking, for the per-client cap on open sign-ins (the server passes its `clientAddress`); the socket address by default. */
  clientKey?(req: IncomingMessage): string;
  readonly now?: () => number;
  readonly timeoutMs?: number;
  /**
   * #1632 slice 2 [automapal-orcie-be-4]: the sign-in source registry's view of every granted plugin source (running or not), with the
   * owner's switch. Set: an off source refuses `start` and the callback, and an on source the host can't serve now (stopped, failing,
   * not registered) answers `start` with 503 and no call. Unset (tests of the routes alone): every mounted entry is on.
   */
  sources?(): ReadonlyArray<PluginSourceState>;
  /**
   * #1632 slice 4 [automapal-orcie-be-4]: after a sign-in core accepted (and `signedIn` named the person), the source's groups go
   * here for the owner's group-to-role map. A throw is swallowed: the map never fails a sign-in. Groups are never audited.
   */
  groupRoles?(a: { sourceId: string; personId: string; groups: readonly string[] }): void;
  /**
   * #1632 slice 3 (d1632 §3) [automapal-orcie-be-4]: an invite link's `join` token on `start`, checked: its hash while the link still
   * works, else undefined (the start lands on `/?join=link_unknown` and the plugin is never called). The hash rides in the flow, never
   * in a URL, and reaches `signedIn` as `joinHash`. Unset: a `join` token is ignored.
   */
  joinHash?(token: string): string | undefined;
  /**
   * #1660 slice 3 [automapal-orcie-be-4]: more headers that carry the client's address (the server passes the one its tunnel sets),
   * dropped from a hook's request on top of the usual ones. A plugin never learns who is asking from where.
   */
  readonly ipHeaders?: readonly string[];
  /**
   * #1662 slice 2 (d1662 §3.4) [automapal-orcie-be-2]: chat-channel hooks. A channel's hook path answers only on
   * `/plugins/<id>/hook/<path>/<key>` with a live binding's key; a missing, unknown or revoked key is a 404 before the body is read
   * and the plugin never wakes. Every hook request gets a `requestId` (for `hook.verify`), a keyed one also its `bindingRef`.
   */
  readonly channelHooks?: {
    isChannelHook(pluginId: string, path: string): boolean;
    lookup(pluginId: string, path: string, key: string): { bindingId: string; bindingRef: string } | undefined;
    openRequest(pluginId: string, path: string, bindingId: string | undefined, headers: Readonly<Record<string, string>>, body: Buffer): string | undefined;
  };
}

export interface PluginSourceState { readonly pluginId: string; readonly signinId: string; readonly enabled: boolean; readonly state: "ok" | "unavailable" }

export interface SigninButton { readonly pluginId: string; readonly id: string; readonly label: string; readonly href: string }

export interface PluginRoutes {
  /** Serves a `/plugins/...` request and returns true; returns false for any other path. */
  handle(req: IncomingMessage, res: ServerResponse): Promise<boolean>;
  /** The sign-in buttons of the enabled plugins with the `people: ["link"]` grant. */
  signinButtons(): SigninButton[];
  /** d1632 §4: a plugin refusal's outcome, once: undefined when the id is unknown, already taken or older than 2 minutes. */
  takeOutcome(id: string): SigninOutcomeView | undefined;
}

const OURS = new Set(PLUGIN_ROUTES.map((r) => `${r.method} ${r.pattern}`));
/** Never forwarded to a hook: Orcie's own credentials, and headers that belong to the connection or a proxy. */
const STRIPPED = new Set(["cookie", "authorization", "proxy-authorization", "connection", "keep-alive", "transfer-encoding", "upgrade", "te", "trailer", "proxy-connection", "host",
  // #1660 slice 3 [automapal-orcie-be-4]: the client's address, as a relay, tunnel or proxy hands it on.
  "orcie-client-ip", "cf-connecting-ip", "x-real-ip", "true-client-ip", "x-client-ip", "x-cluster-client-ip"]);
const COOKIE = "orcie_plugin_signin";
const sha = (v: string) => createHash("sha256").update(v).digest();

interface Outcome { readonly view: SigninOutcomeView; readonly created: number }
interface Flow { readonly pluginId: string; readonly signinId: string; readonly preHash: Buffer; readonly created: number; readonly client: string; readonly joinHash?: string }

export function createPluginRoutes(o: PluginRoutesOptions): PluginRoutes {
  const ipHeaders = new Set((o.ipHeaders ?? []).map((h) => h.toLowerCase()));
  for (const p of PLUGIN_ROUTES) o.registry.register(p);
  const now = o.now ?? Date.now;
  const timeoutMs = o.timeoutMs ?? PLUGIN_ROUTE_LIMITS.timeoutMs;
  const flows = new Map<string, Flow>();
  const outcomes = new Map<string, Outcome>();
  const audit = (kind: string, detail: string) => { o.audit.record({ kind, detail }, new Date(now())); };
  // D1660 §1: the plugins whose cookie was dropped since this start, so each audits once.
  const cookieDropped = new Set<string>();
  const dropCookie = (pluginId: string) => { if (!cookieDropped.has(pluginId)) { cookieDropped.add(pluginId); audit("plugin.cookie_dropped", pluginId); } };

  const find = (id: string): MountedPlugin | undefined => validId(id) ? o.plugins().find((p) => p.id === id && p.enabled) : undefined;
  const linkGranted = (p: MountedPlugin) => p.people.includes("link");

  const notFound = (req: IncomingMessage, res: ServerResponse) => {
    req.resume();
    res.writeHead(404, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify({ error: "not_found" }));
    return true;
  };
  const redirect = (res: ServerResponse, where: string, cookie?: string) => {
    res.writeHead(302, { Location: where, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "Content-Length": 0, ...(cookie ? { "Set-Cookie": cookie } : {}) });
    res.end();
    return true;
  };
  const cookieFor = (req: IncomingMessage, pluginId: string, value: string, maxAgeSec: number) => {
    const secure = typeof o.secureCookies === "function" ? o.secureCookies(req) : o.secureCookies === true;
    return `${COOKIE}=${value}; Path=/plugins/${pluginId}/signin/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure ? "; Secure" : ""}`;
  };
  const readCookie = (req: IncomingMessage): string | undefined => {
    for (const part of (req.headers.cookie ?? "").split(";")) {
      const [k, ...v] = part.trim().split("=");
      if (k === COOKIE) return v.join("=");
    }
    return undefined;
  };
  /** Adds a cookie to any Set-Cookie already on `res` (core's session cookie, set by `signedIn`) instead of replacing it. */
  const appendCookie = (res: ServerResponse, cookie: string) => {
    const had = res.getHeader("Set-Cookie");
    const list = had === undefined ? [] : Array.isArray(had) ? had.map(String) : [String(had)];
    if (!list.includes(cookie)) list.push(cookie);
    res.setHeader("Set-Cookie", list);
  };
  const sourceOf = (pluginId: string, signinId: string) => o.sources?.().find((x) => x.pluginId === pluginId && x.signinId === signinId);
  const unavailable = (res: ServerResponse, pluginId: string) => {
    audit("plugin.signin", `${pluginId} refused unavailable`);
    res.writeHead(503, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify({ error: "unavailable", code: "unavailable" }));
    return true;
  };
  const sweep = () => { const t = now(); for (const [k, f] of flows) if (t - f.created > PLUGIN_ROUTE_LIMITS.stateTtlMs) flows.delete(k); };
  const sweepOutcomes = () => { const t = now(); for (const [k, x] of outcomes) if (t - x.created > PLUGIN_ROUTE_LIMITS.outcomeTtlMs) outcomes.delete(k); };
  /** Keeps a refusal for the sign-in page and returns its one-use id. */
  const keepOutcome = (view: SigninOutcomeView): string => {
    sweepOutcomes();
    while (outcomes.size >= PLUGIN_ROUTE_LIMITS.outcomeMax) outcomes.delete(outcomes.keys().next().value as string);
    const oid = randomBytes(18).toString("base64url");
    outcomes.set(oid, { view, created: now() });
    return oid;
  };

  async function hook(req: IncomingMessage, res: ServerResponse, id: string, path: string, key?: string): Promise<boolean> {
    const p = find(id);
    const entry = HOOK_PATH.test(path) ? p?.ports.hooks?.find((h) => h.path === path) : undefined;
    if (!p || !entry) return notFound(req, res);
    const ch = o.channelHooks;
    const channel = ch?.isChannelHook(p.id, path) === true;
    // A channel hook only with a live key, and a key only on a channel hook: else 404, body unread, plugin asleep.
    if (channel !== (key !== undefined)) return notFound(req, res);
    const bound = channel && ch && key !== undefined ? ch.lookup(p.id, path, key) : undefined;
    if (channel && !bound) return notFound(req, res);
    const max = Math.min(entry.maxBody ?? PLUGIN_ROUTE_LIMITS.hookDefaultBody, PLUGIN_ROUTE_LIMITS.hookMaxBody);
    const answer = (status: number, body: Buffer = Buffer.alloc(0)) => {
      audit("plugin.hook", `${p.id} ${path} ${status}`);
      let type = "text/plain; charset=utf-8";
      try { if (body.length) { JSON.parse(body.toString("utf8")); type = "application/json"; } } catch { /* plain text */ }
      res.writeHead(status, {
        "Content-Type": type, "Content-Length": body.length, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox", "Referrer-Policy": "no-referrer",
      });
      res.end(body);
      return true;
    };
    const declared = Number(req.headers["content-length"] ?? "0");
    if (Number.isFinite(declared) && declared > max) { req.resume(); return answer(413); }
    const chunks: Buffer[] = [];
    let size = 0, over = false;
    try {
      for await (const c of req) {
        size += (c as Buffer).length;
        if (size > max) { over = true; break; }
        chunks.push(c as Buffer);
      }
    } catch { over = true; }
    if (over) { req.resume(); res.setHeader("Connection", "close"); return answer(413); }
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers)) {
      const name = k.toLowerCase();
      if (v === undefined || STRIPPED.has(name) || ipHeaders.has(name) || name.startsWith("proxy-") || name.startsWith("x-forwarded-") || name === "forwarded") continue;
      headers[name] = Array.isArray(v) ? v.join(", ") : v;
    }
    const raw = Buffer.concat(chunks);
    const requestId = ch?.openRequest(p.id, path, bound?.bindingId, headers, raw);
    let reply: unknown;
    try {
      reply = await callWithTimeout(p, "hook.request", {
        path, headers, body: raw.toString("base64"),
        ...(requestId !== undefined ? { requestId } : {}), ...(bound ? { bindingRef: bound.bindingRef } : {}),
      }, timeoutMs);
    } catch (e) {
      return answer(e instanceof PluginPortError && e.code === "timeout" ? 504 : 502);
    }
    if (!isObj(reply)) return answer(502);
    if (replyCarriesCookie(reply)) dropCookie(p.id);
    const status = reply["status"], b = reply["body"];
    // 200-599 (§4), less 3xx: a hook sets no headers, so no Location, and a redirect from Orcie's origin is not a hook's to make.
    if (typeof status !== "number" || !Number.isInteger(status) || status < 200 || status > 599 || (status >= 300 && status < 400)) return answer(502);
    if (b === undefined) return answer(status);
    if (typeof b !== "string" || b.length > Math.ceil(PLUGIN_ROUTE_LIMITS.replyMaxBytes / 3) * 4 || !BASE64.test(b)) return answer(502);
    return answer(status, Buffer.from(b, "base64"));
  }

  async function start(req: IncomingMessage, res: ServerResponse, id: string, url: URL): Promise<boolean> {
    req.resume();
    const p = find(id);
    const want = url.searchParams.get("entry");
    if (o.sources && validId(id)) {
      // The registry knows the plugin's granted sources whether its run is up or not: an off one is refused, one it can't serve is a 503.
      const known = o.sources().filter((x) => x.pluginId === id);
      const k = want === null ? (known.length === 1 ? known[0] : undefined) : known.find((x) => x.signinId === want);
      if (!k) return notFound(req, res);
      if (!k.enabled) { audit("plugin.signin", `${id} refused source_off`); return redirect(res, "/?signin=failed"); }
      if (k.state !== "ok" || !p?.ports.signin?.some((e) => e.id === k.signinId)) return unavailable(res, id);
    }
    const entries = p?.ports.signin ?? [];
    const entry = want === null ? (entries.length === 1 ? entries[0] : undefined) : entries.find((e) => e.id === want);
    if (!p || !entry) return notFound(req, res);
    const refuse = (code: string) => { audit("plugin.signin", `${p.id} refused ${code}`); return redirect(res, "/?signin=failed"); };
    if (!linkGranted(p)) return refuse("people_not_granted");
    const joinToken = url.searchParams.get("join");
    let joinHash: string | undefined;
    if (joinToken !== null && o.joinHash) {
      joinHash = o.joinHash(joinToken);
      if (joinHash === undefined) { audit("invite.link_refused", "link_unknown"); return redirect(res, "/?join=link_unknown"); }
    }
    sweep();
    const state = randomBytes(32).toString("base64url"), pre = randomBytes(24).toString("base64url");
    const provider = pluginSigninProvider(p, entry, timeoutMs, () => dropCookie(p.id));
    let target: string;
    try {
      target = (await provider.begin({ state, redirect: `${o.origin(req)}/plugins/${p.id}/signin/callback` })).url;
    } catch (e) {
      return refuse(e instanceof PluginPortError ? e.code : "plugin_error");
    }
    // Never "busy": like core's Google flow, the oldest open sign-in gives way, the asking client's own first (a flood from one
    // client only displaces itself), then the oldest overall. Map order is insertion order.
    const client = (o.clientKey ? o.clientKey(req) : req.socket.remoteAddress) ?? "unknown";
    const mine = [...flows].filter(([, f]) => f.client === client);
    for (let i = 0; i <= mine.length - PLUGIN_ROUTE_LIMITS.statePerClient; i++) flows.delete(mine[i]![0]);
    while (flows.size >= PLUGIN_ROUTE_LIMITS.stateMax) flows.delete(flows.keys().next().value as string);
    flows.set(state, { pluginId: p.id, signinId: entry.id, preHash: sha(pre), created: now(), client, ...(joinHash ? { joinHash } : {}) });
    return redirect(res, target, cookieFor(req, p.id, pre, PLUGIN_ROUTE_LIMITS.stateTtlMs / 1000));
  }

  async function callback(req: IncomingMessage, res: ServerResponse, id: string, url: URL): Promise<boolean> {
    req.resume();
    const p = find(id);
    if (!p || !(p.ports.signin?.length)) return notFound(req, res);
    const clear = cookieFor(req, p.id, "", 0);
    const refuse = (code: string) => { audit("plugin.signin", `${p.id} refused ${code}`); return redirect(res, "/?signin=failed", clear); };
    const state = url.searchParams.get("state") ?? "";
    const flow = flows.get(state);
    // Spent before anything else, so a state is used once whatever happens next.
    if (flow) flows.delete(state);
    const pre = readCookie(req);
    if (!flow || flow.pluginId !== p.id || now() - flow.created > PLUGIN_ROUTE_LIMITS.stateTtlMs || !pre || !timingSafeEqual(sha(pre), flow.preHash)) return refuse("bad_state");
    const entry = p.ports.signin?.find((e) => e.id === flow.signinId);
    if (!entry) return refuse("bad_state");
    // Turned off after the start: the finish is refused too, with the state already spent and no call to the plugin.
    if (o.sources && !sourceOf(p.id, entry.id)?.enabled) return refuse("source_off");
    if (!linkGranted(p)) return refuse("people_not_granted");
    const provider = pluginSigninProvider(p, entry, timeoutMs, () => dropCookie(p.id));
    let identity: SigninIdentity;
    try {
      identity = await provider.complete({ query: url.search.replace(/^\?/, "") });
    } catch (e) {
      if (e instanceof PluginRefusal) {
        // d1632 §4: the code is audited, the text only waits (in memory) for the page that asks with the one-use id.
        audit("plugin.signin", `${p.id} refused ${e.code}`);
        const oid = keepOutcome({ source: entry.label, code: e.code, ...(e.texts ? { message: e.texts } : {}) });
        return redirect(res, `/?signin=failed&outcome=${oid}`, clear);
      }
      return refuse(e instanceof PluginPortError ? e.code : "plugin_error");
    }
    // Cleared before and after core's step: core sets its session cookie on `res` and the clear is added to it, never in its place.
    appendCookie(res, clear);
    let done: Awaited<ReturnType<SignedIn>>;
    try {
      done = await o.signedIn({ pluginId: p.id, signinId: entry.id, identity, req, res, ...(flow.joinHash ? { joinHash: flow.joinHash } : {}) });
    } catch { done = { ok: false, code: "core_error" }; }
    if (!done.ok) {
      const code = /^[a-z_]{1,40}$/.test(done.code) ? done.code : "refused";
      audit("plugin.signin", `${p.id} refused ${code}`);
      if (!res.headersSent) { appendCookie(res, clear); redirect(res, "/?signin=failed"); }
      return true;
    }
    audit("plugin.signin", `${p.id} ok`);
    // A plugin that sends no groups field (an old SDK) leaves roles alone; an empty list means "in no group".
    if (o.groupRoles && done.personId && identity.groups !== undefined) {
      try { o.groupRoles({ sourceId: `${p.id}--${entry.id}`, personId: done.personId, groups: identity.groups }); } catch { /* never fails the sign-in */ }
    }
    if (done.personRef) provider.linked({ sub: identity.sub, personRef: done.personRef });
    if (!res.headersSent) { appendCookie(res, clear); redirect(res, "/"); }
    return true;
  }

  return {
    async handle(req, res) {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (url.pathname !== "/plugins" && !url.pathname.startsWith("/plugins/")) return false;
      const method = (req.method ?? "GET").toUpperCase();
      const hit = method === "GET" || method === "POST" ? o.registry.lookup(method, url.pathname) : undefined;
      if (!hit || !OURS.has(`${hit.policy.method} ${hit.policy.pattern}`)) return notFound(req, res);
      const id = hit.params["id"] ?? "";
      switch (`${hit.policy.method} ${hit.policy.pattern}`) {
        case "POST /plugins/:id/hook/:path": return hook(req, res, id, hit.params["path"] ?? "");
        case "POST /plugins/:id/hook/:path/:key": return hook(req, res, id, hit.params["path"] ?? "", hit.params["key"] ?? "");
        case "GET /plugins/:id/signin/start": return start(req, res, id, url);
        default: return callback(req, res, id, url);
      }
    },
    signinButtons() {
      return o.plugins().filter((p) => p.enabled && validId(p.id) && linkGranted(p)).flatMap((p) => (p.ports.signin ?? []).filter((e) => !o.sources || sourceOf(p.id, e.id)?.enabled === true).map((e) => ({
        pluginId: p.id, id: e.id, label: e.label, href: `/plugins/${p.id}/signin/start?entry=${encodeURIComponent(e.id)}`,
      })));
    },
    takeOutcome(id) {
      const x = outcomes.get(id);
      if (!x) return undefined;
      outcomes.delete(id);
      return now() - x.created > PLUGIN_ROUTE_LIMITS.outcomeTtlMs ? undefined : x.view;
    },
  };
}
