// #1440 slice 3: the host-side `fetch` a plugin calls over the protocol (docs/design/plugin-host.md §5, §6). Author: automapal-orcie-be-4.
// A plugin container has `--network none`; this module is its only way out. Every call is checked again: https on 443 only, the
// host exactly one of the granted `net` hosts, no userinfo, every resolved address public (mcp-egress.ts's guard, the server's own
// addresses included), then one request pinned to the checked IP. Redirects are never followed. 60 calls a minute, 10 s, 1 MB out,
// 5 MB back. Secrets: the plugin writes `{{secret:NAME}}` in a header or the body and the host fills it in just before sending, only
// for a host the slot allows; any exact copy of a secret in the reply comes back as `[secret]`. The plugin never holds a raw value.
// Slice 3b [automapal-orcie-be-3]: an owner-set URL slot (`urlHost`) is used only as the whole URL `{{secret:NAME}}`; its approved
// host, not `net`, is what it may reach, its path and query are redacted too, and a 3xx to it loses its Location.
// The 10 s covers the whole call, DNS lookup included. Refusals throw PluginFetchError with a fixed code and audit
// `plugin.refused <id> <code>` (rate_limited at most once a minute, so a looping plugin can't flood the audit); a reply audits
// `plugin.fetch <id> <METHOD> <host> <status> <ms>` (no path or query). `pluginFetcher` plugs it into the supervisor's JSON-RPC.
// #1794 slice 3 [automapal-orcie-be]: `bodyFile` (the file is the whole body) and `multipart` (core builds the boundary) send a
// file the reply was given a ref for (d1794 §6.2), each in its own function below. Only with a `files` port, and only for the binding
// in scope; a revoke cuts the upload (`revoked`). A file send has 60 s and the file's cap, and its audit line ends ` file <bytes>`.
import { randomBytes } from "node:crypto";
import { isIP } from "node:net";
import { PLUGIN_CHANNEL_FILE_LIMITS, PLUGIN_FETCH_FILE_ERRORS, type PluginFetchFileError, type PluginFetchPart } from "@orcie/contract";
import type { AuditLog } from "../ports.js";
import type { InstalledPlugin, PluginFetcher } from "../domain/plugin-host.js";
import { PluginRpcError } from "../domain/plugin-rpc.js";
import { httpsHost } from "../domain/vault-egress.js";
import { pinnedRequest, type LocalFetchInit } from "./local-fetch.js";
import { ownAddresses, refusedAddress, type EgressTls, type Resolve } from "./mcp-egress.js";
import { urlSlotSyntax } from "./plugin-url-slot.js";
import { isPluginAudienceSlot, type PluginHostSecretSlot, type PluginKeySecretSlot } from "@orcie/contract";

export const PLUGIN_FETCH_LIMITS = { perMinute: 60, timeoutMs: 10_000, requestMaxBytes: 1024 * 1024, responseMaxBytes: 5 * 1024 * 1024 } as const;

export const PLUGIN_FETCH_CODES = [
  "bad_request", "bad_url", "not_https", "bad_port", "userinfo", "host_not_granted", "private_address", "unreachable", "bad_method",
  "bad_header", "unknown_secret", "secret_not_set", "secret_not_allowed", "rate_limited", "too_big", "response_too_big", "timeout",
  "secret_scope", ...PLUGIN_FETCH_FILE_ERRORS,
] as const;
export type PluginFetchCode = (typeof PLUGIN_FETCH_CODES)[number];

/** The RPC error a refused or failed `fetch` becomes. The message is only the code: never a URL, a header or a secret. */
export class PluginFetchError extends Error {
  constructor(readonly code: PluginFetchCode) { super(code); this.name = "PluginFetchError"; }
}

export interface PluginFetchRequest { readonly url: string; readonly method?: string; readonly headers?: Readonly<Record<string, string>>; readonly body?: string; readonly saveTo?: string;
  /** #1794 §6.2: a fileRef from this reply; the file is the whole body. */
  readonly bodyFile?: string;
  /** #1794 §6.2: a multipart/form-data body of text parts and fileRef parts. */
  readonly multipart?: readonly PluginFetchPart[] }

/** #1794 slice 3: what a file send reads (channel-files-out's `open`), for the binding in scope only. */
export interface PluginFetchFiles {
  open(scope: { readonly bindingId: string } | undefined, fileRef: string):
    { readonly bytes: Buffer; readonly contentType: string; readonly signal: AbortSignal; done(): void } | { readonly error: PluginFetchFileError };
}
type OpenFile = Exclude<ReturnType<PluginFetchFiles["open"]>, { readonly error: PluginFetchFileError }>;
export interface PluginFetchRequest { readonly url: string; readonly method?: string; readonly headers?: Readonly<Record<string, string>>; readonly body?: string; readonly saveTo?: string }
/** A `saveTo` fetch answers `size` and no `body` (d1794 §3.2). */
export type PluginFetchBodyResponse = { readonly status: number; readonly headers: Record<string, string>; readonly body: string; readonly size?: undefined };
export type PluginFetchResponse =
  | PluginFetchBodyResponse
  | { readonly status: number; readonly headers: Record<string, string>; readonly size: number; readonly body?: undefined };
/** A fetch without `saveTo` always answers a `body`. */
export interface PluginFetchFn {
  (req: PluginFetchRequest & { readonly saveTo?: undefined }): Promise<PluginFetchBodyResponse>;
  (req: PluginFetchRequest): Promise<PluginFetchResponse>;
}

/**
 * #1794 slice 2 [automapal-orcie-be-4]: where a `saveTo` fetch writes (d1794 §3.2). Taking a slot uses its saveRef up. The bytes go to
 * `write` as they arrive; then exactly one of `done` (a 2xx, every byte under `maxBytes`) or `fail` (anything else: nothing is kept).
 */
export interface PluginFetchSaveSlot {
  readonly bindingId: string; readonly channelId: string; readonly maxBytes: number;
  /** Aborted when the slot dies before `done` (the binding is revoked, or the row settles): the transfer is cut, `revoked`. */
  readonly signal: AbortSignal;
  write(chunk: Uint8Array): void;
  done(size: number): void;
  fail(code: string): void;
}

/** `urlHost` (#1440 slice 3b): a `"url": true` slot whose host the owner approved; it is used only as the whole `fetch` URL. */
export interface PluginSecretSlot {
  readonly name: string; readonly hosts: readonly string[]; readonly urlHost?: string;
  /** #1795 §14.1 [automapal-orcie-be-4]: an RS256 key slot, for `oauth.token` only: never filled (`secret_scope`), never opened here. */
  readonly key?: true;
}
/** What the owner approved (§4 `initialize`): may be less than the manifest asked for. */
export interface PluginFetchGrants { readonly net: readonly string[]; readonly secrets: readonly PluginSecretSlot[] }

export type PinnedRequest = (a: { ip: string; port: number; https: boolean; host: string }, u: URL, init: LocalFetchInit, tls?: EgressTls) => Promise<Response>;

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
  /** #1662 §3.1, §7.3 [automapal-orcie-be]: the per-binding slots of each chat channel (`channels[].secrets`), by channel id. */
  readonly bindingSlots?: Readonly<Record<string, readonly PluginSecretSlot[]>>;
  /** The one binding the plugin is working for now (a `channel.reply` or a binding's hook call in flight), else undefined (none, or
   *  more than one at once: then no binding slot is filled). */
  bindingScope?(): { readonly bindingId: string; readonly channelId: string } | undefined;
  /** That binding's own value for a slot of its channel, or undefined when unset. */
  bindingSecretValue?(bindingId: string, name: string): string | undefined;
  /** #1795 §14.6 [automapal-orcie-be]: the channels' audience slots. They are read only by `jwt-rs256`, never sent: secret_scope. */
  readonly audienceSlots?: readonly string[];
  /** #1795 §14.3 [automapal-orcie-be-4]: more values to redact from the reply, read per call (the plugin's live `oauth.token` tokens). */
  extraRedactions?(): readonly string[];
  /** #1794 slice 3 [automapal-orcie-be]: without it `bodyFile` and `multipart` stay `bad_request`. */
  readonly files?: PluginFetchFiles;
  /** #1794 slice 2 [automapal-orcie-be-4]: takes the slot a `channel.file_get` saveRef names (one use), or says why it can't. */
  saveSlot?(ref: string): PluginFetchSaveSlot | "save_used" | "revoked";
}

/** d1794 §3.2: a `saveTo` transfer gets 60 s, not 10 s. */
const SAVE_TIMEOUT_MS = 60_000;

const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
/** Set by the host, never by the plugin: the Host header must stay the checked name, and the length is the filled-in body's. */
const DROPPED = new Set(["host", "content-length", "transfer-encoding", "connection", "keep-alive", "upgrade", "te", "trailer", "proxy-authorization", "proxy-connection"]);
const PLACEHOLDER = /\{\{secret:([A-Za-z0-9_]{1,64})\}\}/g;
/** #1440 slice 3b [automapal-orcie-be-3]: an owner-set URL slot as the whole `fetch` URL, nothing before or after it (§6). */
const WHOLE_URL = /^\{\{secret:([A-Za-z0-9_]{1,64})\}\}$/;
const TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

export function createPluginFetch(o: PluginFetchOptions): PluginFetchFn {
  const now = o.now ?? Date.now;
  const net = new Set(o.grants.net.map((h) => h.toLowerCase()));
  const slots = new Map(o.grants.secrets.map((s) => [s.name, new Set((s.hosts ?? []).map((h) => h.toLowerCase()))]));
  /** #1795 [automapal-orcie-be-4]: key slots, install and binding: `oauth.token` signs with them; `fetch` never fills or opens one. */
  const keySlots = new Set([...o.grants.secrets, ...Object.values(o.bindingSlots ?? {}).flat()].filter((s) => s.key === true).map((s) => s.name));
  /** URL slots with an approved host. A `"url": true` slot not approved yet has no `urlHost` and is never filled. */
  const urlSlots = new Map(o.grants.secrets.filter((s) => typeof s.urlHost === "string" && s.urlHost !== "").map((s) => [s.name, s.urlHost!.toLowerCase()]));
  const send = o.request ?? pinnedRequest;
  /** Every per-binding slot name, of any channel: a name that is one of these is filled only from the binding in scope. */
  const bindingNames = new Set(Object.values(o.bindingSlots ?? {}).flatMap((l) => l.map((s) => s.name)));
  const bindingHosts = (channelId: string, name: string): Set<string> | undefined => {
    const s = (o.bindingSlots?.[channelId] ?? []).find((x) => x.name === name);
    return s ? new Set((s.hosts ?? []).map((h) => h.toLowerCase())) : undefined;
  };
  const audienceNames = new Set(o.audienceSlots ?? []);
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

  /** Every value of this plugin's own slots that is set, longest first so a secret that contains another is redacted whole. A URL
   *  slot's path and query are redacted too (raw and as the parser writes them), since they can be the credential on their own. */
  const allSecrets = (): string[] => [...slots.keys()].filter((n) => !keySlots.has(n))
    .flatMap((n) => { const v = o.secretValue(n); return typeof v !== "string" || v === "" ? [] : urlSlots.has(n) ? [v, ...urlPath(v)] : [v]; })
    .sort((a, b) => b.length - a.length);
  const redact = (s: string, secrets: readonly string[]): string => secrets.reduce((acc, v) => acc.split(v).join("[secret]"), s);

  const fetchOne = async (req: PluginFetchRequest): Promise<PluginFetchResponse> => {
    const t0 = now();
    calls = calls.filter((t) => t > t0 - 60_000);
    if (calls.length >= PLUGIN_FETCH_LIMITS.perMinute) refuse("rate_limited");
    calls.push(t0);

    // One budget for the whole call (10 s, or 60 s for a saveTo): started before the DNS lookup, so a stalled resolver can't hold it open.
    const ac = new AbortController();
    const saving = typeof req === "object" && req !== null && "saveTo" in req;
    const isFile = typeof req === "object" && req !== null && ("bodyFile" in req || "multipart" in req);
    let timer = setTimeout(() => ac.abort(), saving ? SAVE_TIMEOUT_MS : PLUGIN_FETCH_LIMITS.timeoutMs);
    const opened: OpenFile[] = [];
    const aborted = new Promise<never>((_ok, fail) => ac.signal.addEventListener("abort", () => fail(new Error("aborted")), { once: true }));
    aborted.catch(() => undefined);
    /** #1794 slice 2: the slot this call saves into, once taken; any refusal after that fails it, so nothing is kept. */
    let slot: PluginFetchSaveSlot | undefined;
    /** The slot's signal fired: the vendor request is aborted and the call answers `revoked` (as a file send's open does, s3). */
    let cut = false;
    const why = (): "revoked" | "timeout" | "unreachable" => cut ? "revoked" : ac.signal.aborted ? "timeout" : "unreachable";
    try {
      if (typeof req !== "object" || req === null || typeof req.url !== "string") refuse("bad_request");
      if (req.body !== undefined && typeof req.body !== "string") refuse("bad_request");
      // #1794 slice 1 [automapal-orcie-be-2]: the contract names saveTo, bodyFile and multipart (d1794 §3.2, §6). Slice 2
      // [automapal-orcie-be-4]: saveTo is a string saveRef, with no body (§3.2). Slice 3 [automapal-orcie-be]: bodyFile and multipart
      // go through with a `files` port, never together with each other, a body or a saveTo.
      if (isFile && (saving || !o.files || ("bodyFile" in req && "multipart" in req) || req.body !== undefined)) refuse("bad_request");
      if (saving) {
        if (typeof req.saveTo !== "string" || req.saveTo === "" || req.body !== undefined) refuse("bad_request");
        const s = o.saveSlot?.(req.saveTo!) ?? "save_used";
        if (s === "save_used" || s === "revoked") refuse(s);
        slot = s as PluginFetchSaveSlot;
        slot.signal.addEventListener("abort", () => { cut = true; ac.abort(); }, { once: true });
        if (slot.signal.aborted) { cut = true; ac.abort(); }
      }
      const method = (req.method ?? "GET").toUpperCase();
      if (!METHODS.has(method)) refuse("bad_method");

      // The URL: checked before anything is resolved. A placeholder in it is refused, so a secret can never land in a path or query,
      // except an owner-set URL slot written as the whole URL (§2, §6): filled in here, then checked as the owner's URL was at approval
      // and held to that slot's approved host, which is not a `net` grant. Any failure is secret_not_allowed, so the code says nothing
      // about the URL. [automapal-orcie-be-3]
      let u: URL;
      let h: string;
      const whole = WHOLE_URL.exec(req.url);
      if (whole) {
        const name = whole[1]!;
        if (!slots.has(name)) refuse("unknown_secret");
        const approved = urlSlots.get(name);
        if (approved === undefined) refuse("secret_not_allowed"); // a header/body slot, or a URL slot not approved yet
        const v = o.secretValue(name);
        if (v === undefined || v === "") refuse("secret_not_set");
        const c = urlSlotSyntax(v);
        if (!c.ok || c.host !== approved || /\{\{secret:|%7B%7Bsecret:/i.test(v!) || httpsHost(c.url!.href) !== approved) return refuse("secret_not_allowed");
        u = c.url!;
        h = approved!;
      } else {
        try { u = new URL(req.url); } catch { return refuse("bad_url"); }
        if (u.protocol !== "https:") refuse("not_https");
        if (u.username !== "" || u.password !== "") refuse("userinfo");
        if (u.port !== "") refuse("bad_port"); // "https://x:443" normalises to "", so only 443 gets through
        if (/\{\{secret:|%7B%7Bsecret:/i.test(req.url) || /%7B%7Bsecret:/i.test(u.href)) refuse("bad_url");
        const host = httpsHost(u.href);
        if (!host || isIP(host.replace(/^\[|\]$/g, "")) || !net.has(host)) refuse("host_not_granted");
        h = host!;
      }

      // Secrets: every placeholder must name one of this plugin's own slots, be set, and allow this host. Filled in only after the checks.
      const raw = req.headers ?? {};
      if (typeof raw !== "object" || Array.isArray(raw)) refuse("bad_header");
      // #1662 §7.3: a per-binding slot is filled only from the one binding in scope, and only with a slot of that binding's channel.
      // Read once, so the fill and the redaction see the same binding. Another binding's slot, or none in scope: secret_scope (audited).
      // A saveTo is for the saveRef's own binding (§3.2), whatever else is in flight.
      const scope = slot ? { bindingId: slot.bindingId, channelId: slot.channelId } : bindingNames.size > 0 ? o.bindingScope?.() : undefined;
      const fill = (s: string): string => s.replace(PLACEHOLDER, (_m, name: string) => {
        if (!slots.has(name) && audienceNames.has(name)) return refuse("secret_scope");
        if (keySlots.has(name)) return refuse("secret_scope"); // #1795 §14.1: a key slot is for `oauth.token` only
        if (!slots.has(name) && bindingNames.has(name)) {
          const hosts = scope ? bindingHosts(scope.channelId, name) : undefined;
          if (!scope || !hosts) return refuse("secret_scope");
          const v = o.bindingSecretValue?.(scope.bindingId, name);
          if (v === undefined || v === "") return refuse("secret_not_set");
          if (!hosts.has(h)) return refuse("secret_not_allowed");
          return v;
        }
        const allowed = slots.get(name);
        if (!allowed) return refuse("unknown_secret");
        if (urlSlots.has(name)) return refuse("secret_not_allowed"); // a URL slot is the whole URL and nowhere else (§6)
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
      let body: string | Buffer | undefined = req.body === undefined ? undefined : fill(req.body);
      if (body !== undefined && Buffer.byteLength(body) > PLUGIN_FETCH_LIMITS.requestMaxBytes) refuse("too_big");
      let fileBytes = 0;
      if (isFile) {
        if (method === "GET" || method === "HEAD") refuse("bad_request");
        // The file is opened only for the binding in scope now; an upload of any other binding's file is `file_scope`.
        const fscope = o.bindingScope?.();
        const openRef = (ref: unknown): OpenFile => {
          const f = typeof ref === "string" ? o.files!.open(fscope, ref) : { error: "file_scope" as const };
          if ("error" in f) return refuse(f.error);
          opened.push(f);
          f.signal.addEventListener("abort", () => { cut = true; ac.abort(); }, { once: true });
          if (f.signal.aborted) { cut = true; ac.abort(); }
          return f;
        };
        const built = req.bodyFile !== undefined ? bodyFileBody(req.bodyFile, openRef) : multipartBody(req.multipart, openRef, fill);
        if (!built) return refuse("bad_request");
        body = built.body;
        fileBytes = built.fileBytes;
        if (!Object.keys(headers).some((k) => k.toLowerCase() === "content-type") || req.multipart !== undefined) {
          for (const k of Object.keys(headers)) if (k.toLowerCase() === "content-type") delete headers[k];
          headers["content-type"] = built.contentType;
        }
        if (body.byteLength > PLUGIN_CHANNEL_FILE_LIMITS.maxBytes + PLUGIN_FETCH_LIMITS.requestMaxBytes) refuse("too_large");
        // §6.2: a file send has 60 s from here.
        clearTimeout(timer);
        timer = setTimeout(() => ac.abort(), PLUGIN_CHANNEL_FILE_LIMITS.transferTimeoutMs);
      }

      // The address: resolved for this call, every answer public, then pinned to the checked one.
      let ips: string[];
      try { ips = await Promise.race([o.resolve(h), aborted]); } catch { return refuse(why()); }
      if (cut) refuse("revoked");
      if (ips.length === 0) refuse("unreachable");
      const own = o.own ?? ownAddresses();
      if (ips.some((ip) => refusedAddress(ip, false, own) !== undefined)) refuse("private_address");

      const secrets = [...allSecrets(), ...(o.extraRedactions?.() ?? []).filter((v) => v !== ""), ...(scope ? (o.bindingSlots?.[scope.channelId] ?? []).flatMap((x) => {
        if (x.key === true) return [];
        const v = o.bindingSecretValue?.(scope.bindingId, x.name); return typeof v === "string" && v !== "" ? [v] : [];
      }) : [])].sort((a, b) => b.length - a.length);
      let res: Response;
      try {
        res = await send({ ip: ips[0]!, port: 443, https: true, host: h }, u, { method, headers, ...(body !== undefined && method !== "GET" && method !== "HEAD" ? { body } : {}), signal: ac.signal }, o.tls);
      } catch { return refuse(why()); }
      const chunks: Buffer[] = [];
      let n = 0;
      // §3.2: a non-2xx saves nothing; its body isn't read.
      const saveOk = slot !== undefined && res.status >= 200 && res.status < 300;
      if (slot && !saveOk) void res.body?.cancel().catch(() => undefined);
      else if (res.body) {
        const reader = res.body.getReader();
        try {
          for (;;) {
            const r = await Promise.race([reader.read(), aborted]); // a stalled body still ends at the 10 s mark
            if (r.done) break;
            n += r.value.byteLength;
            if (slot) {
              // §3.2: the stream stops at cap+1 and nothing is kept.
              if (n > slot.maxBytes) { ac.abort(); void reader.cancel().catch(() => undefined); return refuse("too_large"); }
              slot.write(r.value);
              continue;
            }
            if (n > PLUGIN_FETCH_LIMITS.responseMaxBytes) { ac.abort(); void reader.cancel().catch(() => undefined); return refuse("response_too_big"); }
            chunks.push(Buffer.from(r.value));
          }
        } catch (e) {
          if (e instanceof PluginFetchError) throw e;
          void reader.cancel().catch(() => undefined);
          return refuse(why());
        }
      }
      const out: Record<string, string> = {};
      // A redirect from an owner-set URL loses its Location: the target is often the same secret URL, or a path that is part of it.
      const dropLocation = whole !== null && res.status >= 300 && res.status < 400;
      res.headers.forEach((v, k) => { if (!(dropLocation && k === "location")) out[k] = redact(v, secrets); });
      if (cut) refuse("revoked"); // cut after the last chunk: nothing is kept
      if (slot) {
        // §8: `save <bytes>` is what was kept (0 for a non-2xx, which fails the slot).
        const size = saveOk ? n : 0;
        o.audit.record({ kind: "plugin.fetch", detail: `${o.pluginId} ${method} ${h} ${res.status} ${now() - t0} save ${size}` }, new Date(now()));
        const s = slot;
        slot = undefined;
        if (saveOk) s.done(size); else s.fail("fetch_failed");
        return { status: res.status, headers: out, size };
      }
      const text = redact(Buffer.concat(chunks).toString("utf8"), secrets);
      if (cut) refuse("revoked");
      o.audit.record({ kind: "plugin.fetch", detail: `${o.pluginId} ${method} ${h} ${res.status} ${now() - t0}${isFile ? ` file ${fileBytes}` : ""}` }, new Date(now()));
      return { status: res.status, headers: out, body: text };
    } catch (e) {
      if (slot) { const s = slot; slot = undefined; s.fail(e instanceof PluginFetchError && (e.code === "too_large" || e.code === "revoked") ? e.code : "fetch_failed"); }
      throw e;
    } finally { clearTimeout(timer); for (const f of opened) f.done(); }
  };
  return fetchOne as PluginFetchFn;
}

type Built = { readonly body: Buffer; readonly contentType: string; readonly fileBytes: number };

/** #1794 §6.2 `bodyFile`: the file is the whole body, sent as its stored type unless the plugin set one. */
function bodyFileBody(ref: unknown, open: (ref: unknown) => OpenFile): Built | undefined {
  if (typeof ref !== "string" || ref === "") return undefined;
  const f = open(ref);
  return { body: f.bytes, contentType: f.contentType, fileBytes: f.bytes.byteLength };
}

const PART_NAME = /^[A-Za-z0-9._-]{1,64}$/;
/** #1794 §6.2 `multipart`: text parts (secrets filled as in a body) and file parts; core picks the boundary and the part headers. */
function multipartBody(parts: unknown, open: (ref: unknown) => OpenFile, fill: (s: string) => string): Built | undefined {
  if (!Array.isArray(parts) || parts.length === 0 || parts.length > 2 * PLUGIN_CHANNEL_FILE_LIMITS.filesPerMessage + 10) return undefined;
  const boundary = `orcie-${randomBytes(12).toString("hex")}`;
  const out: Buffer[] = [];
  let fileBytes = 0;
  const q = (s: string) => s.replace(/["\\]/g, "_");
  for (const p of parts as unknown[]) {
    if (typeof p !== "object" || p === null) return undefined;
    const { name, value, fileRef, filename } = p as Record<string, unknown>;
    if (typeof name !== "string" || !PART_NAME.test(name)) return undefined;
    if (typeof fileRef === "string") {
      if (value !== undefined || typeof filename !== "string" || filename === "" || filename.length > 200 || /[\r\n\0]/.test(filename)) return undefined;
      const f = open(fileRef);
      fileBytes += f.bytes.byteLength;
      out.push(Buffer.from(`--${boundary}\r\ncontent-disposition: form-data; name="${name}"; filename="${q(filename)}"\r\ncontent-type: ${f.contentType.replace(/[\r\n]/g, "")}\r\n\r\n`), f.bytes, Buffer.from("\r\n"));
    } else if (typeof value === "string" && fileRef === undefined && filename === undefined) {
      out.push(Buffer.from(`--${boundary}\r\ncontent-disposition: form-data; name="${name}"\r\n\r\n${fill(value)}\r\n`));
    } else return undefined;
  }
  if (fileBytes === 0 && !parts.some((p) => typeof (p as { fileRef?: unknown }).fileRef === "string")) return undefined; // a multipart without a file is a plain body
  out.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(out), contentType: `multipart/form-data; boundary=${boundary}`, fileBytes };
}

/** A URL slot value's path+query and its path alone, raw and as the URL parser writes them, when there is more than "/". */
function urlPath(v: string): string[] {
  const s = urlSlotSyntax(v);
  if (!s.ok) return [];
  const rest = /^https:\/\/[^/?#]*([/?][^#]*)?$/i.exec(v.trim())?.[1] ?? "";
  const rawPath = rest.split("?")[0]!;
  return [...new Set([s.url!.pathname + s.url!.search, s.url!.pathname, rest, rawPath])].filter((x) => x !== "" && x !== "/");
}

/**
 * The supervisor's `fetcher` (plugin-host.ts): one createPluginFetch per installed plugin, its grants the owner's `net` and only the
 * slots both granted by name and given hosts. A refusal answers the plugin with its code; anything else is `unreachable`.
 */
export function pluginFetcher(o: Omit<PluginFetchOptions, "pluginId" | "grants" | "secretValue" | "bindingSlots" | "bindingScope" | "bindingSecretValue" | "audienceSlots" | "extraRedactions" | "files" | "saveSlot"> & {
  /** The value of a plugin's own slot (the `plugin:<id>` namespace), or undefined when unset. */
  secretValue(pluginId: string, name: string): string | undefined;
  /** #1662 §7.3 [automapal-orcie-be]: the binding a plugin is working for now (plugin-host's `bindingScope`). */
  bindingScope?(pluginId: string): { readonly bindingId: string; readonly channelId: string } | undefined;
  /** A binding's own value for one of its channel's slots; the binding must be the plugin's. */
  bindingSecretValue?(pluginId: string, bindingId: string, name: string): string | undefined;
  /** #1795 §14.3 [automapal-orcie-be-4]: the plugin's live `oauth.token` tokens, redacted from every reply. */
  extraRedactions?(pluginId: string): readonly string[];
  /** #1794 slice 3 [automapal-orcie-be]: channel-files-out's `open`, by plugin. */
  openFile?(pluginId: string, scope: { readonly bindingId: string } | undefined, fileRef: string): ReturnType<PluginFetchFiles["open"]>;
  /** #1794 slice 2 [automapal-orcie-be-4]: takes a saveRef this plugin was given on `channel.file_get`. */
  saveSlot?(pluginId: string, ref: string): PluginFetchSaveSlot | "save_used" | "revoked";
}): (p: InstalledPlugin) => PluginFetcher {
  return (p) => {
    const granted = new Set(p.grants.secrets);
    const f = createPluginFetch({
      ...o,
      pluginId: p.pluginId,
      grants: { net: p.grants.net, secrets: (p.secretSlots ?? []).filter((s) => granted.has(s.name)) },
      secretValue: (name) => o.secretValue(p.pluginId, name),
      // §7.3: the per-binding slots are the granted channels' own (the owner approved their hosts with the channel).
      bindingSlots: Object.fromEntries((p.grants.ports?.channels ?? []).filter((c) => c.secrets?.length)
        .map((c) => [c.id, c.secrets!.filter((s): s is PluginHostSecretSlot | PluginKeySecretSlot => !isPluginAudienceSlot(s)).map((x) => x.key === "rs256" ? { name: x.name, hosts: [], key: true as const } : { name: x.name, hosts: x.hosts })])),
      audienceSlots: (p.grants.ports?.channels ?? []).flatMap((c) => (c.secrets ?? []).filter((s) => isPluginAudienceSlot(s)).map((s) => s.name)),
      bindingScope: () => o.bindingScope?.(p.pluginId),
      bindingSecretValue: (bindingId, name) => o.bindingSecretValue?.(p.pluginId, bindingId, name),
      extraRedactions: () => o.extraRedactions?.(p.pluginId) ?? [],
      ...(o.openFile ? { files: { open: (scope, ref) => o.openFile!(p.pluginId, scope, ref) } } : {}),
      saveSlot: (ref) => o.saveSlot?.(p.pluginId, ref) ?? "save_used",
    });
    return async (params) => {
      try { return await f(params as PluginFetchRequest); } catch (e) {
        throw new PluginRpcError(e instanceof PluginFetchError ? e.code : "unreachable");
      }
    };
  };
}

// [automapal-orcie-be-4]
