// #1795 slice (c), d1662 §14.3 [automapal-orcie-be-4]: the host call `oauth.token {slot, scope}`. A plugin asks for an access token;
// core signs an RFC 7523 assertion with the owner's RS256 key slot and posts it to the manifest's one `oauth.tokenUrl`. The key never
// leaves this module: it is parsed from the slot's stored JSON, used by the signer, and dropped. The token does reach the plugin.
// The request is core's own, with the plugin-host.md §5 guard: https on 443, no userinfo, every resolved address public (the server's
// own refused too), one request pinned to the checked address, no redirects, 10 s, a 64 KB answer. Tokens are cached per (install,
// binding or "-", slot, scope) while they have more than 60 s left; racing calls share one request; 30 calls a minute per install,
// cached answers included. Audit `plugin.oauth <id> <binding|-> <slot> <scope> ok|<code>`: never the assertion, token or body.
import { createPrivateKey, randomBytes, sign, type KeyObject } from "node:crypto";
import { isIP } from "node:net";
import { PLUGIN_OAUTH_LIMITS, type PluginOAuthCode, type PluginOAuthDecl } from "@orcie/contract";
import type { AuditLog } from "../ports.js";
import { httpsHost } from "../domain/vault-egress.js";
import { pinnedRequest, type LocalFetchInit } from "./local-fetch.js";
import { ownAddresses, refusedAddress, type EgressTls, type Resolve } from "./mcp-egress.js";

const TIMEOUT_MS = 10_000;
const CLIENT_ID = /^[\x20-\x7e]{1,255}$/;
const KEY_ID = /^[\x21-\x7e]{1,255}$/;
const TOKEN = new RegExp(`^[\\x21-\\x7e]{1,${PLUGIN_OAUTH_LIMITS.tokenChars}}$`);

export interface PluginOAuthKey { readonly clientId: string; readonly key: KeyObject; readonly keyId?: string }

/** §14.1: a key slot's value, `{clientId, privateKey, keyId?}` with a PKCS#8 PEM RSA key of 2048–4096 bits. Anything else: undefined
 *  (`bad_key` at save). Never throws, and never puts the value in an error. */
export function parseKey(value: string): PluginOAuthKey | undefined {
  let v: unknown;
  try { v = JSON.parse(value); } catch { return undefined; }
  if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  if (Object.keys(o).some((k) => k !== "clientId" && k !== "privateKey" && k !== "keyId")) return undefined;
  const { clientId, privateKey, keyId } = o;
  if (typeof clientId !== "string" || !CLIENT_ID.test(clientId)) return undefined;
  if (keyId !== undefined && (typeof keyId !== "string" || !KEY_ID.test(keyId))) return undefined;
  if (typeof privateKey !== "string" || !/^\s*-{5}BEGIN PRIVATE KEY-{5}[\s\S]+-{5}END PRIVATE KEY-{5}\s*$/.test(privateKey)) return undefined;
  let key: KeyObject;
  try { key = createPrivateKey({ key: privateKey, format: "pem" }); } catch { return undefined; }
  const bits = key.asymmetricKeyDetails?.modulusLength;
  if (key.asymmetricKeyType !== "rsa" || typeof bits !== "number" || bits < 2048 || bits > 4096) return undefined;
  return { clientId, key, ...(typeof keyId === "string" ? { keyId } : {}) };
}

type PinnedRequest = (a: { ip: string; port: number; https: boolean; host: string }, u: URL, init: LocalFetchInit, tls?: EgressTls) => Promise<Response>;
export type PluginOAuthAnswer = { accessToken: string; expiresAt: number } | { error: { code: PluginOAuthCode } };
export interface PluginOAuthScope { readonly bindingId: string; readonly channelId: string }

/** What an installed plugin may mint with: its manifest `oauth`, its granted install key slots, and each granted channel's key slots. */
export interface PluginOAuthPlugin {
  readonly oauth?: PluginOAuthDecl;
  readonly installKeys: readonly string[];
  readonly channelKeys: Readonly<Record<string, readonly string[]>>;
}

export interface PluginOAuthOptions {
  readonly audit: AuditLog;
  readonly resolve: Resolve;
  readonly now?: () => number;
  readonly own?: ReadonlySet<string>;
  readonly tls?: EgressTls;
  /** For tests: replaces `pinnedRequest` (connect to `a.ip`, keep the name's Host and TLS name, never follow a redirect). */
  readonly request?: PinnedRequest;
  plugin(pluginId: string): PluginOAuthPlugin | undefined;
  /** The stored value of one of the plugin's own slots, or undefined when unset. */
  secretValue(pluginId: string, name: string): string | undefined;
  /** A binding's stored value for one of its channel's slots, or undefined when unset or the binding is off. */
  bindingSecretValue(pluginId: string, bindingId: string, name: string): string | undefined;
}

export interface PluginOAuth {
  /** `oauth.token`; `scope` is the binding the plugin is working for now (plugin-host's `bindingScope`), if any. */
  token(pluginId: string, params: unknown, scope?: PluginOAuthScope): Promise<PluginOAuthAnswer>;
  /** Forgets cached tokens: the plugin's all, or one binding's. An answer in flight is then not cached. */
  drop(pluginId: string, bindingId?: string): void;
  /** Every token the plugin was given that hasn't expired (a drop doesn't forget these), for its `fetch` redaction. */
  liveTokens(pluginId: string): readonly string[];
}

class Refusal extends Error { constructor(readonly code: PluginOAuthCode, readonly status?: number) { super(code); } }

interface Cached { readonly accessToken: string; readonly expiresAt: number }
interface PerPlugin {
  calls: number[];
  rateAuditedAt: number;
  generation: number;
  readonly cache: Map<string, Cached & { readonly bindingId: string }>;
  readonly inflight: Map<string, Promise<Cached>>;
  readonly okAuditedAt: Map<string, number>;
  /** Every token handed out, until it expires: a drop forgets the cache, not what the plugin already holds. */
  readonly issued: Map<string, number>;
}

export function createPluginOAuth(o: PluginOAuthOptions): PluginOAuth {
  const now = o.now ?? Date.now;
  const send = o.request ?? pinnedRequest;
  const state = new Map<string, PerPlugin>();
  const of = (pid: string): PerPlugin => {
    let s = state.get(pid);
    if (!s) state.set(pid, s = { calls: [], rateAuditedAt: -Infinity, generation: 0, cache: new Map(), inflight: new Map(), okAuditedAt: new Map(), issued: new Map() });
    return s;
  };
  const audit = (pid: string, bid: string, slot: string, scope: string, what: string): void => {
    o.audit.record({ kind: "plugin.oauth", detail: `${pid} ${bid} ${slot} ${scope} ${what}` }, new Date(now()));
  };
  /** A slot or scope the plugin made up goes in the audit only as printable ASCII, capped, so it can't forge a line. */
  const shown = (v: unknown): string => typeof v === "string" && /^[\x21-\x7e]{1,200}$/.test(v) ? v : "?";

  async function mint(decl: PluginOAuthDecl, k: PluginOAuthKey, scope: string): Promise<Cached> {
    const iat = Math.floor(now() / 1000);
    const b64 = (x: unknown): string => Buffer.from(JSON.stringify(x)).toString("base64url");
    const head = b64({ alg: "RS256", typ: "JWT", ...(k.keyId !== undefined ? { kid: k.keyId } : {}) });
    const claims = b64({ iss: k.clientId, sub: k.clientId, aud: decl.tokenUrl, scope, iat, exp: iat + PLUGIN_OAUTH_LIMITS.assertionSeconds, jti: randomBytes(16).toString("base64url") });
    const assertion = `${head}.${claims}.${sign("sha256", Buffer.from(`${head}.${claims}`), k.key).toString("base64url")}`;
    const body = new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }).toString();

    let u: URL;
    try { u = new URL(decl.tokenUrl); } catch { throw new Refusal("token_unreachable"); }
    const h = httpsHost(u.href);
    if (u.protocol !== "https:" || u.port !== "" || u.username !== "" || u.password !== "" || !h || isIP(h.replace(/^\[|\]$/g, ""))) throw new Refusal("token_unreachable");
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
    const aborted = new Promise<never>((_ok, fail) => ac.signal.addEventListener("abort", () => fail(new Error("aborted")), { once: true }));
    aborted.catch(() => undefined);
    try {
      let ips: string[];
      try { ips = await Promise.race([o.resolve(h), aborted]); } catch { throw new Refusal("token_unreachable"); }
      const own = o.own ?? ownAddresses();
      if (ips.length === 0 || ips.some((ip) => refusedAddress(ip, false, own) !== undefined)) throw new Refusal("token_unreachable");
      let res: Response;
      try {
        res = await Promise.race([send({ ip: ips[0]!, port: 443, https: true, host: h }, u, {
          method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body, signal: ac.signal,
        }, o.tls), aborted]);
      } catch { throw new Refusal("token_unreachable"); }
      if (res.status < 200 || res.status > 299) { void res.body?.cancel().catch(() => undefined); throw new Refusal("token_refused", res.status); }
      const chunks: Buffer[] = [];
      let n = 0;
      if (res.body) {
        const reader = res.body.getReader();
        try {
          for (;;) {
            const r = await Promise.race([reader.read(), aborted]);
            if (r.done) break;
            n += r.value.byteLength;
            if (n > PLUGIN_OAUTH_LIMITS.responseMaxBytes) { void reader.cancel().catch(() => undefined); throw new Refusal("bad_response"); }
            chunks.push(Buffer.from(r.value));
          }
        } catch (e) {
          if (e instanceof Refusal) throw e;
          void reader.cancel().catch(() => undefined);
          throw new Refusal("token_unreachable");
        }
      }
      let j: unknown;
      try { j = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw new Refusal("bad_response"); }
      const r = typeof j === "object" && j !== null && !Array.isArray(j) ? j as Record<string, unknown> : {};
      const { access_token: tok, token_type: type, expires_in: exp } = r;
      if (typeof tok !== "string" || !TOKEN.test(tok) || typeof type !== "string" || type.toLowerCase() !== "bearer"
        || typeof exp !== "number" || !Number.isFinite(exp) || exp < PLUGIN_OAUTH_LIMITS.expiresInMin || exp > PLUGIN_OAUTH_LIMITS.expiresInMax) {
        throw new Refusal("bad_response");
      }
      return { accessToken: tok, expiresAt: now() + Math.floor(exp * 1000) };
    } finally { clearTimeout(timer); }
  }

  return {
    async token(pid, params, scope) {
      const s = of(pid);
      const p = typeof params === "object" && params !== null ? params as Record<string, unknown> : {};
      const slotShown = shown(p["slot"]), scopeShown = shown(p["scope"]);
      const t0 = now();
      s.calls = s.calls.filter((t) => t > t0 - 60_000);
      if (s.calls.length >= PLUGIN_OAUTH_LIMITS.perMinute) {
        // Like `fetch`: a looping plugin writes one rate_limited line a minute, not one a call.
        if (t0 - s.rateAuditedAt >= 60_000) { s.rateAuditedAt = t0; audit(pid, "-", slotShown, scopeShown, "rate_limited"); }
        return { error: { code: "rate_limited" } };
      }
      s.calls.push(t0);
      let bid = "-";
      try {
        const plugin = o.plugin(pid);
        const decl = plugin?.oauth;
        const { slot, scope: want } = p;
        if (!plugin || !decl || typeof want !== "string" || !decl.scopes.includes(want)) throw new Refusal("bad_scope");
        if (typeof slot !== "string") throw new Refusal("secret_scope");
        // An install slot first (fetch's order); a binding slot only from the binding in scope, and only one of its channel's.
        let value: string | undefined;
        if (plugin.installKeys.includes(slot)) value = o.secretValue(pid, slot);
        else if (scope && (plugin.channelKeys[scope.channelId] ?? []).includes(slot)) { bid = scope.bindingId; value = o.bindingSecretValue(pid, bid, slot); }
        else throw new Refusal("secret_scope");
        const key = `${bid}\0${slot}\0${want}`;
        const hit = s.cache.get(key);
        let got: Cached;
        if (hit && hit.expiresAt - now() > PLUGIN_OAUTH_LIMITS.marginMs) got = hit;
        else {
          let run = s.inflight.get(key);
          if (!run) {
            if (value === undefined || value === "") throw new Refusal("no_secret");
            const k = parseKey(value);
            if (!k) throw new Refusal("no_secret");
            const gen = s.generation, b = bid;
            run = mint(decl, k, want).then((c) => { if (s.generation === gen) s.cache.set(key, { ...c, bindingId: b }); return c; })
              .finally(() => { if (s.inflight.get(key) === run) s.inflight.delete(key); });
            s.inflight.set(key, run);
          }
          got = await run;
        }
        s.issued.set(got.accessToken, got.expiresAt);
        // Per binding as well (lead #8076 [automapal-orcie-be-4]): one binding's ok line doesn't hide another's within the minute.
        if (now() - (s.okAuditedAt.get(key) ?? -Infinity) >= 60_000) { s.okAuditedAt.set(key, now()); audit(pid, bid, slot, want, "ok"); }
        return { accessToken: got.accessToken, expiresAt: got.expiresAt };
      } catch (e) {
        const r = e instanceof Refusal ? e : new Refusal("token_unreachable");
        audit(pid, bid, slotShown, scopeShown, r.status !== undefined ? `${r.code} ${r.status}` : r.code);
        return { error: { code: r.code } };
      }
    },
    drop(pid, bindingId) {
      const s = state.get(pid);
      if (!s) return;
      s.generation++;
      for (const [k, v] of s.cache) if (bindingId === undefined || v.bindingId === bindingId) s.cache.delete(k);
      // Calls still in flight finish for their callers but, with the generation moved on, are not cached.
      if (bindingId === undefined) s.inflight.clear();
      else for (const k of s.inflight.keys()) if (k.startsWith(`${bindingId}\0`)) s.inflight.delete(k);
    },
    liveTokens(pid) {
      const s = state.get(pid);
      if (!s) return [];
      const t = now();
      for (const [tok, exp] of s.issued) if (exp <= t) s.issued.delete(tok);
      return [...s.issued.keys()];
    },
  };
}

// [automapal-orcie-be-4]
