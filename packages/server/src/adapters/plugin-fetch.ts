// #1440 slice 3: the host-side `fetch` a plugin calls over the protocol (docs/design/plugin-host.md §5, §6). Author: automapal-orcie-be-4.
// A plugin container has `--network none`; this module is its only way out. Every call is checked again: https on 443 only, the
// host exactly one of the granted `net` hosts, no userinfo, every resolved address public (mcp-egress.ts's guard, the server's own
// addresses included), then one request pinned to the checked IP. Redirects are never followed. 60 calls a minute, 10 s, 1 MB out,
// 5 MB back. Secrets: the plugin writes `{{secret:NAME}}` in a header or the body and the host fills it in just before sending, only
// for a host the slot allows; any exact copy of a secret in the reply comes back as `[secret]`. The plugin never holds a raw value.
// The 10 s covers the whole call, DNS lookup included. Refusals throw PluginFetchError with a fixed code and audit
// `plugin.refused <id> <code>` (rate_limited at most once a minute, so a looping plugin can't flood the audit); a reply audits
// `plugin.fetch <id> <METHOD> <host> <status> <ms>` (no path or query). `pluginFetcher` plugs it into the supervisor's JSON-RPC.
// #1440 slice 3b [automapal-orcie-be]: an owner-set URL slot is reached only by a `url` that is exactly `{{secret:NAME}}`. The value
// gets every URL check again (plugin-url-slot.ts) and its host must still be the approved `urlHost`; that host is not a `net` grant.
// The value is redacted from the reply like any secret, a 3xx from it comes back without Location, and it counts in the same 60.
import { isIP } from "node:net";
import type { AuditLog } from "../ports.js";
import type { InstalledPlugin, PluginFetcher } from "../domain/plugin-host.js";
import { PluginRpcError } from "../domain/plugin-rpc.js";
import { httpsHost } from "../domain/vault-egress.js";
import { pinnedRequest, type LocalFetchInit } from "./local-fetch.js";
import { urlSlotSyntax } from "./plugin-url-slot.js";
import { ownAddresses, refusedAddress, type EgressTls, type Resolve } from "./mcp-egress.js";

export const PLUGIN_FETCH_LIMITS = { perMinute: 60, timeoutMs: 10_000, requestMaxBytes: 1024 * 1024, responseMaxBytes: 5 * 1024 * 1024 } as const;

export const PLUGIN_FETCH_CODES = [
  "bad_request", "bad_url", "not_https", "bad_port", "userinfo", "host_not_granted", "private_address", "unreachable", "bad_method",
  "bad_header", "unknown_secret", "secret_not_set", "secret_not_allowed", "rate_limited", "too_big", "response_too_big", "timeout",
] as const;
export type PluginFetchCode = (typeof PLUGIN_FETCH_CODES)[number];

/** The RPC error a refused or failed `fetch` becomes. The message is only the code: never a URL, a header or a secret. */
export class PluginFetchError extends Error {
  constructor(readonly code: PluginFetchCode) { super(code); this.name = "PluginFetchError"; }
}

export interface PluginFetchRequest { readonly url: string; readonly method?: string; readonly headers?: Readonly<Record<string, string>>; readonly body?: string }
export interface PluginFetchResponse { readonly status: number; readonly headers: Record<string, string>; readonly body: string }

/** `urlHost` (slice 3b): a URL slot's approved host; such a slot has no `hosts`, so it can't go in a header or the body. */
export interface PluginSecretSlot { readonly name: string; readonly hosts: readonly string[]; readonly urlHost?: string }
/** What the owner approved (§4 `initialize`): may be less than the manifest asked for. */
export interface PluginFetchGrants { readonly net: readonly string[]; readonly secrets: readonly PluginSecretSlot[] }

type PinnedRequest = (a: { ip: string; port: number; https: boolean; host: string }, u: URL, init: LocalFetchInit, tls?: EgressTls) => Promise<Response>;

export interface PluginFetchOptions {
  readonly pluginId: string;
  readonly grants: PluginFetchGrants;
  /** This plugin's stored value for one of its own slots (the `plugin:<id>` namespace), or undefined when the owner hasn't set it. */
  secretValue(name: string): string | undefined;
  readonly resolve: Resolve;
  readonly audit: AuditLog;
  /** The server's own addresses (refused); defaults to the network interfaces. */
  readonly own?: ReadonlySet<string>;
  readonly now?: () => number;
  /** For tests: replaces `pinnedRequest` (same contract: connect to `a.ip`, keep the name's Host and TLS name, never follow a redirect). */
  readonly request?: PinnedRequest;
  readonly tls?: EgressTls;
}

const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
/** Set by the host, never by the plugin: the Host header must stay the checked name, and the length is the filled-in body's. */
const DROPPED = new Set(["host", "content-length", "transfer-encoding", "connection", "keep-alive", "upgrade", "te", "trailer", "proxy-authorization", "proxy-connection"]);
const PLACEHOLDER = /\{\{secret:([A-Za-z0-9_]{1,64})\}\}/g;
const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

export function createPluginFetch(o: PluginFetchOptions): (req: PluginFetchRequest) => Promise<PluginFetchResponse> {
  const now = o.now ?? Date.now;
  const net = new Set(o.grants.net.map((h) => h.toLowerCase()));
  const slots = new Map(o.grants.secrets.map((s) => [s.name, new Set(s.hosts.map((h) => h.toLowerCase()))]));
  const urlHosts = new Map(o.grants.secrets.flatMap((s) => (s.urlHost ? [[s.name, s.urlHost.toLowerCase()] as const] : [])));
  const send = o.request ?? pinnedRequest;
  let calls: number[] = [];
  let rateAuditedAt = -Infinity;

  const refuse = (code: PluginFetchCode): never => {
    if (code === "rate_limited") {
      const t = now();
      if (t - rateAuditedAt < 60_000) throw new PluginFetchError(code);
      rateAuditedAt = t;
    }
    o.audit.record({ kind: "plugin.refused", detail: `${o.pluginId} ${code}` }, new Date(now()));
    throw new PluginFetchError(code);
  };

  /** Every value of this plugin's own slots that is set, longest first so a secret that contains another is redacted whole. */
  const allSecrets = (): string[] => [...slots.keys()].map((n) => o.secretValue(n)).filter((v): v is string => typeof v === "string" && v !== "").sort((a, b) => b.length - a.length);
  const redact = (s: string, secrets: readonly string[]): string => secrets.reduce((acc, v) => acc.split(v).join("[secret]"), s);

  return async (req) => {
    const t0 = now();
    calls = calls.filter((t) => t > t0 - 60_000);
    if (calls.length >= PLUGIN_FETCH_LIMITS.perMinute) refuse("rate_limited");
    calls.push(t0);

    // One 10 s budget for the whole call: started before the DNS lookup, so a stalled resolver can't hold the call open.
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), PLUGIN_FETCH_LIMITS.timeoutMs);
    const aborted = new Promise<never>((_ok, fail) => ac.signal.addEventListener("abort", () => fail(new Error("aborted")), { once: true }));
    aborted.catch(() => undefined);
    try {
      if (typeof req !== "object" || req === null || typeof req.url !== "string") refuse("bad_request");
      if (req.body !== undefined && typeof req.body !== "string") refuse("bad_request");
      const method = (req.method ?? "GET").toUpperCase();
      if (!METHODS.has(method)) refuse("bad_method");

      // Slice 3b: a URL that is exactly `{{secret:NAME}}` of a URL slot becomes the owner's URL, checked again and held to its approved host.
      let target = req.url;
      let urlHost: string | undefined;
      const whole = /^\{\{secret:([A-Za-z0-9_]{1,64})\}\}$/.exec(req.url);
      if (whole) {
        const name = whole[1]!;
        if (!slots.has(name)) refuse("unknown_secret");
        urlHost = urlHosts.get(name);
        if (urlHost === undefined) refuse("bad_url"); // a host slot is never a URL
        const v = o.secretValue(name);
        if (v === undefined || v === "") refuse("secret_not_set");
        const c = urlSlotSyntax(v);
        if (!c.ok) refuse(c.reason === "not_https" || c.reason === "bad_port" || c.reason === "userinfo" ? c.reason : "bad_url");
        if (c.ok && c.host !== urlHost) refuse("secret_not_allowed");
        target = v!;
      }

      // The URL: checked before anything is resolved. A placeholder in it is refused, so a secret can never land in a path or query.
      let u: URL;
      try { u = new URL(target); } catch { return refuse("bad_url"); }
      if (u.protocol !== "https:") refuse("not_https");
      if (u.username !== "" || u.password !== "") refuse("userinfo");
      if (u.port !== "") refuse("bad_port"); // "https://x:443" normalises to "", so only 443 gets through
      if (/\{\{secret:|%7B%7Bsecret:/i.test(target) || /%7B%7Bsecret:/i.test(u.href)) refuse("bad_url");
      const host = httpsHost(u.href);
      if (!host || isIP(host.replace(/^\[|\]$/g, "")) || (urlHost === undefined ? !net.has(host) : host !== urlHost)) refuse(urlHost === undefined ? "host_not_granted" : "secret_not_allowed");
      const h = host!;

      // Secrets: every placeholder must name one of this plugin's own slots, be set, and allow this host. Filled in only after the checks.
      const raw = req.headers ?? {};
      if (typeof raw !== "object" || Array.isArray(raw)) refuse("bad_header");
      const fill = (s: string): string => s.replace(PLACEHOLDER, (_m, name: string) => {
        const allowed = slots.get(name);
        if (!allowed) return refuse("unknown_secret");
        const v = o.secretValue(name);
        if (v === undefined || v === "") return refuse("secret_not_set");
        if (!allowed.has(h)) return refuse("secret_not_allowed");
        return v;
      });
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(raw)) {
        if (!TOKEN.test(k) || typeof v !== "string" || /[\r\n\0]/.test(v)) refuse("bad_header");
        if (DROPPED.has(k.toLowerCase())) continue;
        if (/\{\{secret:/i.test(k)) refuse("bad_header");
        headers[k] = fill(v);
      }
      for (const v of Object.values(headers)) if (/[\r\n\0]/.test(v)) refuse("bad_header"); // a secret value can't split a header
      const body = req.body === undefined ? undefined : fill(req.body);
      if (body !== undefined && Buffer.byteLength(body) > PLUGIN_FETCH_LIMITS.requestMaxBytes) refuse("too_big");

      // The address: resolved for this call, every answer public, then pinned to the checked one.
      let ips: string[];
      try { ips = await Promise.race([o.resolve(h), aborted]); } catch { return refuse(ac.signal.aborted ? "timeout" : "unreachable"); }
      if (ips.length === 0) refuse("unreachable");
      const own = o.own ?? ownAddresses();
      if (ips.some((ip) => refusedAddress(ip, false, own) !== undefined)) refuse("private_address");

      const secrets = allSecrets();
      let res: Response;
      try {
        res = await send({ ip: ips[0]!, port: 443, https: true, host: h }, u, { method, headers, ...(body !== undefined && method !== "GET" && method !== "HEAD" ? { body } : {}), signal: ac.signal }, o.tls);
      } catch { return refuse(ac.signal.aborted ? "timeout" : "unreachable"); }
      const chunks: Buffer[] = [];
      let n = 0;
      if (res.body) {
        const reader = res.body.getReader();
        try {
          for (;;) {
            const r = await Promise.race([reader.read(), aborted]); // a stalled body still ends at the 10 s mark
            if (r.done) break;
            n += r.value.byteLength;
            if (n > PLUGIN_FETCH_LIMITS.responseMaxBytes) { ac.abort(); void reader.cancel().catch(() => undefined); return refuse("response_too_big"); }
            chunks.push(Buffer.from(r.value));
          }
        } catch (e) {
          if (e instanceof PluginFetchError) throw e;
          void reader.cancel().catch(() => undefined);
          return refuse(ac.signal.aborted ? "timeout" : "unreachable");
        }
      }
      const out: Record<string, string> = {};
      res.headers.forEach((v, k) => { out[k] = redact(v, secrets); });
      if (urlHost !== undefined && res.status >= 300 && res.status < 400) delete out["location"]; // slice 3b: where the owner's URL points next stays hidden
      const text = redact(Buffer.concat(chunks).toString("utf8"), secrets);
      o.audit.record({ kind: "plugin.fetch", detail: `${o.pluginId} ${method} ${h} ${res.status} ${now() - t0}` }, new Date(now()));
      return { status: res.status, headers: out, body: text };
    } finally { clearTimeout(timer); }
  };
}

/**
 * The supervisor's `fetcher` (plugin-host.ts): one createPluginFetch per installed plugin, its grants the owner's `net` and only the
 * slots both granted by name and given hosts (or, slice 3b, an approved `urlHost`). A refusal answers the plugin with its code; anything else is `unreachable`.
 */
export function pluginFetcher(o: Omit<PluginFetchOptions, "pluginId" | "grants" | "secretValue"> & {
  /** The value of a plugin's own slot (the `plugin:<id>` namespace), or undefined when unset. */
  secretValue(pluginId: string, name: string): string | undefined;
}): (p: InstalledPlugin) => PluginFetcher {
  return (p) => {
    const granted = new Set(p.grants.secrets);
    const f = createPluginFetch({
      ...o,
      pluginId: p.pluginId,
      grants: { net: p.grants.net, secrets: (p.secretSlots ?? []).filter((s) => granted.has(s.name)) },
      secretValue: (name) => o.secretValue(p.pluginId, name),
    });
    return async (params) => {
      try { return await f(params as PluginFetchRequest); } catch (e) {
        throw new PluginRpcError(e instanceof PluginFetchError ? e.code : "unreachable");
      }
    };
  };
}

// [automapal-orcie-be-4]
