// #1601 slice 3 [automapal-orcie-be-3]: a stand-in for Orcie's side of the protocol (plugin-host.md §4), in the same process, so a
// plugin's tests drive it like the host does. Every message goes through JSON both ways, as on the wire. It answers like the
// server: an ungranted `register` or `messages.post` entry is `not_granted`; `messages.post` keeps threads and `key`s (§3.2);
// `fetch` answers a 204 unless the test says otherwise; kv is a Map. `answer` lets a test answer any call itself.
// #1662 slice 4 [automapal-orcie-frontend]: and the chat-channel side (d1662-chat-channels.md §3.1-§3.4, §4, §9): pairing codes and
// hand-made bindings, each binding's hook URL, `hook.verify` against secrets the plugin never sees, `channel.pair` and
// `channel.deliver` with the server's refusals in its order, `reply` and `revoke`.
// #1794 slice 4 [automapal-orcie-be-3]: and channel files (d1794-channel-files.md §3, §6): `fileGet` mints a one-use `saveRef` and
// sends `channel.file_get`; a `fetch` with `saveTo` fills it (`saved`); `reply` with `files` mints `fileRef`s good for that reply
// only, and a `fetch` with `bodyFile` or `multipart` sends their bytes (`uploads`). The refusals are the host's: `file_scope`,
// `save_used`, `too_large`.
import { createHmac, createPublicKey, generateKeyPairSync, randomBytes, sign as rsaSign, timingSafeEqual, verify as rsaVerify, verify as verifySignature, type KeyObject } from "node:crypto";
import { isPluginAudienceSlot, PLUGIN_AGENT_LIMITS, PLUGIN_CHANNEL_FILE_LIMITS, PLUGIN_API_VERSION, PLUGIN_CHAT_CHANNEL_LIMITS, type PluginFetchFileError, type PluginCloudCallCode, type PluginChannelDeliverError, type PluginChannelPairError, type PluginHookVerifyScheme, PLUGIN_LIMITS, type PluginGrants, type PluginHostCalls, type PluginNotice, type PluginPluginCalls, type PluginPorts } from "@orcie/contract";
import { deliverShapeError, PluginError, type Plugin, type PluginEndpoint } from "./runtime.js";

type PostParams = PluginPluginCalls["messages.post"][0];
type PostResult = PluginPluginCalls["messages.post"][1];
type FetchParams = PluginPluginCalls["fetch"][0];
type FetchResult = PluginPluginCalls["fetch"][1];
type DeliverParams = PluginPluginCalls["channel.deliver"][0];
type DeliverResult = PluginPluginCalls["channel.deliver"][1];
type VerifyResult = PluginPluginCalls["hook.verify"][1];
type OAuthParams = PluginPluginCalls["oauth.token"][0];
type OAuthResult = PluginPluginCalls["oauth.token"][1];
type CloudCallParams = PluginPluginCalls["cloud.call"][0];
type CloudCallResult = PluginPluginCalls["cloud.call"][1];

/** A binding as the host keeps it: "pairing" until a group sends its code, "on" once bound, "revoked" after `revoke`. */
export interface HarnessBinding {
  readonly bindingRef: string;
  readonly channel: string;
  state: "pairing" | "on" | "revoked";
  tenant?: string;
  group?: string;
  groupLabel?: string;
  /** The pairing code, while it can be used. */
  code?: string;
  readonly codeAt: number;
  /** The key in the binding's hook URL (§3.4). */
  readonly hookKey: string;
  /** Per-binding secret values by slot; they never reach the plugin. */
  readonly secrets: Readonly<Record<string, string>>;
  readonly block: readonly string[];
  readonly allow?: readonly string[];
}
export interface HarnessDelivery extends Omit<DeliverParams, "requestId" | "thread"> {
  readonly bindingRef: string; readonly thread: string; readonly seq: number;
  /** #1794 §4.2: the entry has no `files`, so core posts every file of this message as blocked with this code. */
  readonly filesBlocked?: "files_off";
}

/** #1794: a reply file a test hands `reply`; the harness keeps the bytes and gives the plugin only a `fileRef`. */
export interface HarnessReplyFile { readonly name: string; readonly contentType: string; readonly body: string }
/** #1794 §3.2: a `saveTo` fetch the host took into its slot. */
export interface HarnessSaved {
  readonly bindingRef: string; readonly key: string; readonly saveRef: string; readonly url: string;
  readonly status: number; readonly contentType?: string; readonly body: string; readonly size: number;
}
/** #1794 §6: a `bodyFile` or `multipart` fetch, with the bytes the host put in for each ref. */
export interface HarnessUpload {
  readonly url: string; readonly method: string;
  /** `bodyFile`: the file sent as the body. */
  readonly file?: HarnessReplyFile;
  /** `multipart`: the parts as sent, a file part with its bytes. */
  readonly parts?: readonly ({ name: string; value: string } | { name: string; filename: string; file: HarnessReplyFile })[];
}

export interface HarnessOptions {
  readonly pluginId: string;
  /** What the owner granted. Left out, everything the definition declares is granted (`messages` entries `as: ["self"]`). */
  readonly grants?: Partial<Omit<PluginGrants, "ports">> & { readonly ports?: PluginPorts };
  /** The answer to the plugin's `fetch`. Default `{status: 204, headers: {}, body: ""}`. */
  readonly fetch?: (req: FetchParams, ctx: { readonly upload?: HarnessUpload }) => FetchResult | Promise<FetchResult>;
  /** Answer a plugin call before the harness does: return a result, throw a PluginError to refuse, or return undefined to pass. */
  readonly answer?: (method: string, params: Record<string, unknown>) => unknown;
  /** #1662: the vendor tenants the owner allowed; left out, any. */
  readonly tenants?: readonly string[];
  /** #1662: install-level secret values by slot, for `hook.verify` and the `holds_secret` check. */
  readonly secrets?: Readonly<Record<string, string>>;
  /** The clock, for code, requestId and timestamp windows. Default `Date.now`. */
  readonly now?: () => number;
  /** #1795 §14.3 [automapal-orcie-be-4]: the answer to `oauth.token`. Default: a fixed test token, good for an hour. */
  readonly oauth?: (p: OAuthParams) => OAuthResult | Promise<OAuthResult>;
  /** Q150c (#2038 §6.1) [automapal-orcie-fe-3]: the answer to `cloud.call`. Default `{error: {code: "not_shared"}}`, as for an own-mode binding. */
  readonly cloudCall?: (p: CloudCallParams) => CloudCallResult | Promise<CloudCallResult>;
}

export interface PluginHarness {
  /** Send `initialize` and wait for `ready`. */
  start(): Promise<void>;
  readonly ready: boolean;
  /** Each register the harness accepted, in order. */
  readonly registered: PluginPluginCalls["register"][0][];
  /** Each `messages.post` accepted, as sent. */
  readonly posts: PostParams[];
  /** The last accepted post's `{thread, seq}`. */
  lastPost(): PostResult | undefined;
  readonly fetches: FetchParams[];
  readonly logs: PluginPluginCalls["log"][0][];
  /** #1795: each `oauth.token` call, as sent. */
  readonly oauthCalls: OAuthParams[];
  /** Q150c: each `cloud.call`, as sent. */
  readonly cloudCalls: CloudCallParams[];
  readonly kv: Map<string, string>;
  /** Any host call. A refusal rejects with a PluginError. */
  call(method: string, params: Record<string, unknown>): Promise<unknown>;
  callTool(name: string, input: Record<string, unknown>, call?: PluginHostCalls["tool.call"][0]["call"]): Promise<PluginHostCalls["tool.call"][1]>;
  hook(path: string, req?: { headers?: Record<string, string>; body?: string }): Promise<PluginHostCalls["hook.request"][1]>;
  notify(id: string, personRef: string, notice: PluginNotice): Promise<PluginHostCalls["notify.send"][1]>;
  /** #1662: every binding, live: pairing, on and revoked. */
  readonly bindings: HarnessBinding[];
  readonly deliveries: HarnessDelivery[];
  readonly verifies: { requestId: string; slot: string; result: VerifyResult }[];
  /** Every message the harness sent the plugin, as sent. */
  readonly toPlugin: unknown[];
  /** §3.1: the owner asks for a pairing code; it makes a "pairing" binding whose hook URL already works. */
  pairingCode(channel: string, opts?: { secrets?: Record<string, string> }): string;
  /** §3.1 fallback: the owner binds a group by hand. */
  bind(b: { channel: string; tenant: string; group: string; secrets?: Record<string, string>; block?: string[]; allow?: string[] }): HarnessBinding;
  /** §3.4: a request on a binding's hook URL. An unknown or revoked key answers 404 without waking the plugin. */
  channelHook(hookKey: string, req?: { headers?: Record<string, string>; body?: string }): Promise<PluginHostCalls["hook.request"][1]>;
  /** §4: the agent replies in a binding's thread (default: the latest delivery's). A revoked binding's reply is dropped. */
  reply(bindingRef: string, r: { text: string; thread?: string; files?: readonly HarnessReplyFile[]; mode?: "cloud" | "own" }): Promise<PluginHostCalls["channel.reply"][1] | { dropped: "revoked" }>;
  /** #1794 §3.2: core asks for one file a delivery named; the plugin fills a fresh one-use `saveRef` (see `saved`). */
  /** Q165: `{mode: "cloud"}` as the host sends for a shared-mode binding. */
  fileGet(bindingRef: string, key: string, o?: { mode?: "cloud" }): Promise<PluginHostCalls["channel.file_get"][1] & { saveRef: string }>;
  readonly saved: HarnessSaved[];
  readonly uploads: HarnessUpload[];
  /** §3.1/§9: the owner removes a binding; the plugin gets `channel.unbound`. */
  revoke(bindingRef: string): Promise<PluginHostCalls["channel.unbound"][1]>;
  /** #1795 (d1662 §14.2, §14.6): the chat service's fake key set, which a `jwt-rs256` verify reads instead of the manifest's
   *  `jwksUrl`. `sign` makes a token (default claims: the first `jwt` entry's `iss`, `iat` now, `exp` in 5 minutes; `alg` "none"
   *  leaves the signature empty, "HS256" signs with the public key's PEM as the HMAC secret); `rotate` replaces the key, so tokens
   *  signed before have an unknown `kid`; `fail` makes the set unreachable (`no_keys`) until `fail(false)`. */
  readonly jwks: {
    sign(claims?: Record<string, unknown>, o?: { kid?: string; alg?: string; header?: Record<string, unknown> }): string;
    rotate(): void;
    fail(on?: boolean): void;
    /** The current key's `kid`. */
    readonly kid: string;
  };
  /** Make a plugin call straight to the harness's host side, as if the plugin had sent it. */
  asPlugin(method: string, params: Record<string, unknown>): Promise<unknown>;
}

function grantsFor(plugin: Plugin, given: HarnessOptions["grants"]): PluginGrants {
  const def = plugin.definition;
  const ports: PluginPorts = given?.ports ?? {
    notify: Object.keys(def.notify ?? {}).map((id) => ({ id, label: id })),
    hooks: Object.keys(def.hooks ?? {}).map((path) => ({ path })),
    messages: (def.messages ?? []).map((id) => ({ id, label: id, as: ["self"] as const })),
  };
  if (given?.ports === undefined && def.channels !== undefined) {
    (ports as { channels?: PluginPorts["channels"] }).channels = Object.keys(def.channels).map((id) => ({ id, label: id }));
  }
  return { ports, net: given?.net ?? [], secrets: given?.secrets ?? [], people: given?.people ?? [] };
}

const json = (v: unknown): unknown => JSON.parse(JSON.stringify(v)) as unknown;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function pluginHarness(plugin: Plugin, opts: HarnessOptions): PluginHarness {
  const grants = grantsFor(plugin, opts.grants);
  const registered: PluginPluginCalls["register"][0][] = [];
  const posts: PostParams[] = [];
  const results: PostResult[] = [];
  const fetches: FetchParams[] = [];
  const logs: PluginPluginCalls["log"][0][] = [];
  const oauthCalls: OAuthParams[] = [];
  const cloudCalls: CloudCallParams[] = [];
  const kv = new Map<string, string>();
  const threads = new Map<string, number>();
  const keys = new Map<string, PostResult>();
  const waiting = new Map<number, { resolve(v: unknown): void; reject(e: unknown): void }>();
  let nextId = 1;
  let ready = false;
  let onReady: (() => void) | undefined;
  const now = opts.now ?? Date.now;
  const L = PLUGIN_CHAT_CHANNEL_LIMITS;
  const toPlugin: unknown[] = [];
  const bindings: HarnessBinding[] = [];
  const deliveries: HarnessDelivery[] = [];
  const verifies: { requestId: string; slot: string; result: VerifyResult }[] = [];
  // #1795: the fake key set, made on first use (an RSA key takes a moment to make).
  let jwksKey: { kid: string; priv: KeyObject; pub: KeyObject } | undefined;
  let kidSeq = 0;
  let jwksFailed = false;
  const keyPair = () => {
    if (jwksKey === undefined) {
      const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
      jwksKey = { kid: `k${++kidSeq}`, priv: privateKey, pub: publicKey };
    }
    return jwksKey;
  };
  /** One counter for delivery seqs and reply keys, so each is unique in a test. */
  let seq = 0;
  let nextRef = 1;
  let nextThread = 1;
  let badCodes: number[] = [];
  let lockedUntil = 0;
  interface RequestRecord { at: number; bindingRef?: string; headers: Record<string, string>; body: string; verifies: number; verified: boolean; used: boolean }
  const requests = new Map<string, RequestRecord>();
  /** Per binding: event and message keys to their first result, message ids to their thread. */
  const seenEvents = new Map<string, DeliverResult>();
  const seenMessages = new Map<string, DeliverResult>();
  const messageThread = new Map<string, string>();
  const threadLast = new Map<string, string>();
  // #1794: saveRef slots and the live reply's fileRefs.
  const slots = new Map<string, { bindingRef: string; key: string; at: number; used: boolean }>();
  const fileRefs = new Map<string, { bindingRef: string; file: HarnessReplyFile }>();
  const saved: HarnessSaved[] = [];
  const uploads: HarnessUpload[] = [];
  const newRef = (prefix: string) => `${prefix}_${randomBytes(9).toString("base64url")}`;

  const channelEntry = (id: string) => (grants.ports.channels ?? []).find((e) => e.id === id);
  const channelSlots = new Set((grants.ports.channels ?? []).flatMap((e) => (e.secrets ?? []).map((s) => s.name)));
  const crockford = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  const newCode = (): string => `orcie-${[...randomBytes(8)].map((b) => crockford[b % 32]).join("")}`;
  const newBinding = (channel: string, extra: Partial<HarnessBinding>): HarnessBinding => {
    const row: HarnessBinding = {
      bindingRef: `bd_${nextRef++}`, channel, state: "pairing", codeAt: now(), hookKey: randomBytes(16).toString("base64url"),
      secrets: {}, block: [], ...extra,
    };
    bindings.push(row);
    return row;
  };
  const refuse = (code: PluginChannelDeliverError | PluginChannelPairError | PluginFetchFileError): never => { throw new PluginError(code); };
  const lower = (h: Record<string, string>): Record<string, string> => Object.fromEntries(Object.entries(h).map(([k, v]) => [k.toLowerCase(), v]));
  const same = (a: string, b: string): boolean => {
    const x = Buffer.from(a);
    const y = Buffer.from(b);
    return x.length === y.length && timingSafeEqual(x, y);
  };

  function pair(p: PluginPluginCalls["channel.pair"][0]): PluginPluginCalls["channel.pair"][1] {
    if (channelEntry(p.channel) === undefined) refuse("not_granted");
    if (opts.tenants !== undefined && !opts.tenants.includes(p.tenant)) refuse("wrong_tenant");
    const t = now();
    if (t < lockedUntil) refuse("pair_locked");
    const row = bindings.find((b) => b.state === "pairing" && b.channel === p.channel && b.code === p.code && t - b.codeAt <= L.pairCodeTtlMs);
    if (row === undefined) {
      badCodes = [...badCodes.filter((at) => t - at < L.pairBadWindowMs), t];
      if (badCodes.length >= L.pairBadCodes) { lockedUntil = t + L.pairLockMs; badCodes = []; }
      return refuse("bad_code");
    }
    if (bindings.some((b) => b.state === "on" && b.channel === p.channel && b.tenant === p.tenant && b.group === p.group)) refuse("group_bound");
    Object.assign(row, { state: "on", tenant: p.tenant, group: p.group, code: undefined, ...(p.groupLabel !== undefined ? { groupLabel: p.groupLabel } : {}) });
    return { bindingRef: row.bindingRef };
  }

  function deliver(p: DeliverParams): DeliverResult {
    const entry = channelEntry(p.channel);
    if (entry === undefined) return refuse("not_granted");
    if (opts.tenants !== undefined && !opts.tenants.includes(p.tenant)) refuse("wrong_tenant");
    const place = bindings.filter((b) => b.channel === p.channel && b.tenant === p.tenant && b.group === p.group);
    const row = place.find((b) => b.state === "on");
    if (row === undefined) return refuse(place.some((b) => b.state === "revoked") ? "revoked" : "unbound_group");
    if (entry.hook !== undefined) {
      const r = p.requestId !== undefined ? requests.get(p.requestId) : undefined;
      if (r === undefined || now() - r.at > L.requestIdTtlMs) refuse("unverified");
      else if (r.bindingRef !== row.bindingRef) refuse("wrong_binding");
      else if (!r.verified || r.used) refuse("unverified");
      else r.used = true;
    }
    if (row.block.includes(p.sender.id)) refuse("sender_blocked");
    if (row.allow !== undefined && !row.allow.includes(p.sender.id)) refuse("sender_not_allowed");
    const ek = `${row.bindingRef}\n${p.event}`;
    const mk = `${row.bindingRef}\n${p.message}`;
    const first = seenEvents.get(ek) ?? seenMessages.get(mk);
    if (first !== undefined) return { ...first, duplicate: true };
    // #1794 §3.1, §4.8: core's shape checks and codes, then the secret check over the text and the file names.
    const bad = deliverShapeError(p.text, p.files);
    if (bad !== undefined) refuse(bad);
    const files = p.files ?? [];
    const values = [...Object.values(opts.secrets ?? {}), ...Object.values(row.secrets)].filter((v) => v.length > 0);
    if ([p.text, ...files.map((f) => f.name)].some((t) => values.some((v) => t.includes(v)))) refuse("holds_secret");
    const thread = (p.thread !== undefined ? messageThread.get(`${row.bindingRef}\n${p.thread}`) : undefined) ?? `ct_${nextThread++}`;
    const res = { seq: ++seq, thread };
    seenEvents.set(ek, res);
    seenMessages.set(mk, res);
    messageThread.set(mk, thread);
    threadLast.set(`${row.bindingRef}\n${thread}`, p.message);
    deliveries.push({
      bindingRef: row.bindingRef, channel: p.channel, tenant: p.tenant, group: p.group, event: p.event, message: p.message, thread,
      sender: p.sender, text: p.text, mention: p.mention, seq: res.seq, ...(files.length > 0 ? { files } : {}),
      // Core takes the message and posts each file `blocked` with files_off when the entry has no `files` (§4.2).
      ...(files.length > 0 && entry.files === undefined ? { filesBlocked: "files_off" as const } : {}),
    });
    return res;
  }

  /** #1795 §14.2, in its order, against the fake key set. */
  function verifyJwt(r: RequestRecord, scheme: { header: string; prefix?: string }, issuer: string, audience: string): VerifyResult {
    const fail = (code: Exclude<VerifyResult, { ok: true }>["code"]): VerifyResult => ({ ok: false, code });
    const parse = (part: string): unknown => { try { return JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as unknown; } catch { return undefined; } };
    let tok = lower(r.headers)[scheme.header.toLowerCase()];
    if (tok === undefined) return fail("no_header");
    if (scheme.prefix !== undefined) { if (!tok.startsWith(scheme.prefix)) return fail("bad_signature"); tok = tok.slice(scheme.prefix.length); }
    const m = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]*)$/.exec(tok);
    if (Buffer.byteLength(tok) > L.jwtTokenBytes || !m) return fail("bad_signature");
    const [, h64, c64, s64] = m as unknown as [string, string, string, string];
    const head = parse(h64);
    if (!isRecord(head) || head.alg !== "RS256" || typeof head.kid !== "string") return fail("bad_signature");
    if (jwksFailed) return fail("no_keys");
    if (head.kid !== keyPair().kid) return fail("bad_signature");
    const sig = Buffer.from(s64, "base64url");
    let good = false;
    try { good = sig.length > 0 && rsaVerify("RSA-SHA256", Buffer.from(`${h64}.${c64}`), keyPair().pub, sig); } catch { good = false; }
    const claims = parse(c64);
    if (!good || !isRecord(claims)) return fail("bad_signature");
    const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);
    if (!num(claims.exp) || (claims.nbf !== undefined && !num(claims.nbf)) || (claims.iat !== undefined && !num(claims.iat))) return fail("stale");
    const t = now();
    if ((claims.exp as number) * 1000 + L.jwtSkewMs < t) return fail("stale");
    for (const k of ["nbf", "iat"] as const) if (claims[k] !== undefined && (claims[k] as number) * 1000 - L.jwtSkewMs > t) return fail("stale");
    if (claims.iss !== issuer) return fail("bad_signature");
    const aud = claims.aud;
    return aud === audience || (Array.isArray(aud) && aud.includes(audience)) ? { ok: true } : fail("bad_signature");
  }

  function verifyScheme(r: RequestRecord, scheme: PluginHookVerifyScheme, secret: string): VerifyResult {
    const fail = (code: Exclude<VerifyResult, { ok: true }>["code"]): VerifyResult => ({ ok: false, code });
    const headers = lower(r.headers);
    if (scheme.type === "jwt-rs256") return fail("secret_scope");
    if (scheme.type === "token") {
      let given: unknown;
      if (scheme.header !== undefined) given = headers[scheme.header.toLowerCase()];
      else {
        try { const b: unknown = JSON.parse(r.body); given = isRecord(b) ? b[scheme.field] : undefined; } catch { given = undefined; }
      }
      if (typeof given !== "string") return fail("no_header");
      return same(given, secret) ? { ok: true } : fail("bad_signature");
    }
    const sig = headers[scheme.header.toLowerCase()];
    if (sig === undefined) return fail("no_header");
    let message = r.body;
    if (scheme.timestampHeader !== undefined) {
      const ts = headers[scheme.timestampHeader.toLowerCase()];
      if (ts === undefined) return fail("no_header");
      const secs = Number(ts);
      if (!/^\d+$/.test(ts) || Math.abs(now() - secs * 1000) > L.timestampWindowMs) return fail("stale");
      if (scheme.signed !== "body") message = `${ts}${scheme.signed === "timestamp.body" ? "." : ":"}${r.body}`;
    }
    const prefix = scheme.prefix ?? "";
    if (!sig.startsWith(prefix)) return fail("bad_signature");
    const want = createHmac("sha256", secret).update(message).digest(scheme.encoding);
    return same(sig.slice(prefix.length), want) ? { ok: true } : fail("bad_signature");
  }

  function verify(p: PluginPluginCalls["hook.verify"][0]): VerifyResult {
    const r = requests.get(p.requestId);
    let result: VerifyResult;
    if (r === undefined || now() - r.at > L.requestIdTtlMs || r.verifies >= L.verifiesPerRequest) result = { ok: false, code: "no_request" };
    // #2038 §5: the harness opens no request from a cloud push, so `cloud` never passes here.
    else if (p.scheme.type === "cloud" || p.slot === undefined) { r.verifies++; result = { ok: false, code: "bad_signature" }; }
    else {
      const q = p as Extract<PluginPluginCalls["hook.verify"][0], { slot: string }>;
      r.verifies++;
      const row = r.bindingRef !== undefined ? bindings.find((b) => b.bindingRef === r.bindingRef) : undefined;
      const entry = row !== undefined ? channelEntry(row.channel) : undefined;
      const slot = (entry?.secrets ?? []).find((s) => s.name === q.slot);
      const jwt = q.scheme.type === "jwt-rs256";
      // #1795: `jwt-rs256` reads only a binding's audience slot on an entry with `jwt`; no other scheme reads an audience slot.
      const scoped = row !== undefined
        ? slot !== undefined && (jwt ? isPluginAudienceSlot(slot) && entry?.jwt !== undefined : !isPluginAudienceSlot(slot))
        : !jwt && !channelSlots.has(q.slot);
      const secret = row !== undefined ? row.secrets[q.slot] : grants.secrets.includes(q.slot) ? opts.secrets?.[q.slot] : undefined;
      if (!scoped) result = { ok: false, code: "secret_scope" };
      else if (secret === undefined || secret === "") result = { ok: false, code: "no_secret" };
      else if (q.scheme.type === "jwt-rs256") result = verifyJwt(r, q.scheme, entry!.jwt!.issuer, secret);
      else result = verifyScheme(r, q.scheme, secret);
      if (result.ok) r.verified = true;
    }
    verifies.push({ requestId: p.requestId, slot: p.slot ?? "", result }); // a `cloud` check names no slot
    return result;
  }

  const newRequest = (bindingRef: string | undefined, headers: Record<string, string>, body: string): string => {
    const id = `rq_${randomBytes(9).toString("base64url")}`;
    requests.set(id, { at: now(), ...(bindingRef !== undefined ? { bindingRef } : {}), headers, body, verifies: 0, verified: false, used: false });
    return id;
  };

  const granted = (r: PluginPluginCalls["register"][0]): boolean => {
    switch (r.port) {
      case "notify": case "signin": return (grants.ports[r.port] ?? []).some((e) => e.id === r.id);
      case "hooks": return (grants.ports.hooks ?? []).some((e) => e.path === r.path);
      case "messages": return (grants.ports.messages ?? []).some((e) => e.id === r.id);
      case "tools": return (plugin.definition.tools ?? {})[r.name] !== undefined;
      case "channels": return channelEntry(r.id) !== undefined;
      default: return false;
    }
  };

  async function host(method: string, p: Record<string, unknown>): Promise<unknown> {
    const own = opts.answer?.(method, p);
    if (own !== undefined) return own;
    switch (method) {
      case "register": {
        const r = p as PluginPluginCalls["register"][0];
        if (!granted(r)) throw new PluginError("not_granted");
        registered.push(r);
        return { ok: true };
      }
      case "ready":
        ready = true;
        onReady?.();
        return { ok: true };
      case "messages.post": {
        const m = p as PostParams;
        if (!(grants.ports.messages ?? []).some((e) => e.id === m.entry)) throw new PluginError("not_granted");
        if (typeof m.text !== "string" || m.text.length > PLUGIN_AGENT_LIMITS.postTextChars) throw new PluginError("too_long");
        if (m.thread !== undefined && !threads.has(m.thread)) throw new PluginError("bad_thread");
        if (m.key !== undefined) {
          const seen = keys.get(`${m.entry}\n${m.key}`);
          if (seen !== undefined) return seen;
        }
        const thread = m.thread ?? `th_${threads.size + 1}`;
        const seq = (threads.get(thread) ?? 0) + 1;
        threads.set(thread, seq);
        const res = { thread, seq };
        if (m.key !== undefined) keys.set(`${m.entry}\n${m.key}`, res);
        posts.push(m);
        results.push(res);
        return res;
      }
      case "fetch":
        fetches.push(p as unknown as FetchParams);
        return fileFetch(p);
      case "kv.get":
        return { value: kv.get(String(p.key)) ?? null };
      case "kv.put":
        kv.set(String(p.key), String(p.value));
        return { ok: true };
      case "kv.delete":
        kv.delete(String(p.key));
        return { ok: true };
      case "log":
        logs.push(p as PluginPluginCalls["log"][0]);
        return { ok: true };
      case "channel.pair":
        return pair(p as PluginPluginCalls["channel.pair"][0]);
      case "channel.deliver":
        return deliver(p as DeliverParams);
      case "hook.verify":
        return verify(p as PluginPluginCalls["hook.verify"][0]);
      case "oauth.token":
        oauthCalls.push(p as OAuthParams);
        return (await opts.oauth?.(p as OAuthParams)) ?? { accessToken: "harness-test-token", expiresAt: now() + 3_600_000 };
      case "cloud.call":
        cloudCalls.push(p as unknown as CloudCallParams);
        if (p.saveTo !== undefined) return cloudSave(p as unknown as CloudCallParams);
        return (await opts.cloudCall?.(p as unknown as CloudCallParams)) ?? { error: { code: "not_shared" } };
      default:
        throw new PluginError("unknown_method");
    }
  }

  /**
   * Q165 [automapal-orcie-be-3]: a `cloud.call` with `saveTo`, as the host does it: the saveRef's slot is used up, the test's
   * `cloudCall` answers with a base64url body, and that body is decoded into `saved` (url `cloud:<path>`). The plugin gets
   * `{status, headers, size}`, or `{error: {code}}`; only a 2xx within the entry's cap is kept.
   */
  async function cloudSave(p: CloudCallParams): Promise<CloudCallResult> {
    const no = (code: PluginCloudCallCode): CloudCallResult => ({ error: { code } });
    if (p.method !== "GET" || p.media !== true || p.body !== undefined) return no("bad_params");
    const slot = slots.get(String(p.saveTo));
    if (slot === undefined || slot.used || now() - slot.at > PLUGIN_CHANNEL_FILE_LIMITS.saveRefTtlMs) return no("save_used");
    slot.used = true;
    const row = bindings.find((b) => b.bindingRef === slot.bindingRef);
    if (row?.state === "revoked") return no("revoked");
    const r = (await opts.cloudCall?.(p)) ?? no("not_shared");
    if ("error" in r) return r;
    if (!("body" in r)) return no("bad_response");
    if (r.status < 200 || r.status >= 300) return { status: r.status, headers: r.headers, size: 0 };
    const bytes = Buffer.from(r.body, "base64");
    const cap = (row !== undefined ? channelEntry(row.channel)?.files?.maxBytes : undefined) ?? PLUGIN_CHANNEL_FILE_LIMITS.maxBytes;
    if (bytes.length > cap) return no("too_large");
    const contentType = lower(r.headers)["content-type"];
    saved.push({
      bindingRef: slot.bindingRef, key: slot.key, saveRef: String(p.saveTo), url: `cloud:${p.path}`, status: r.status,
      body: bytes.toString("utf8"), size: bytes.length, ...(contentType !== undefined ? { contentType } : {}),
    });
    return { status: r.status, headers: r.headers, size: bytes.length };
  }

  /** #1794 §3.2, §6: a plain fetch, or one that fills a saveRef slot or sends reply files by ref. */
  async function fileFetch(p: Record<string, unknown>): Promise<unknown> {
    const req = p as unknown as FetchParams;
    const answer = async (ctx: { upload?: HarnessUpload }): Promise<FetchResult> =>
      (await opts.fetch?.(req, ctx)) ?? { status: 204, headers: {}, body: "" };
    const fileOf = (ref: unknown): HarnessReplyFile => fileRefs.get(String(ref))?.file ?? refuse("file_scope");
    if (p.saveTo !== undefined) {
      const slot = slots.get(String(p.saveTo));
      if (slot === undefined || now() - slot.at > PLUGIN_CHANNEL_FILE_LIMITS.saveRefTtlMs) return refuse("file_scope");
      const row = bindings.find((b) => b.bindingRef === slot.bindingRef);
      if (row?.state === "revoked") refuse("revoked");
      if (slot.used) refuse("save_used");
      slot.used = true;
      const r = await answer({});
      const body = typeof r.body === "string" ? r.body : "";
      const size = Buffer.byteLength(body);
      const cap = (row !== undefined ? channelEntry(row.channel)?.files?.maxBytes : undefined) ?? PLUGIN_CHANNEL_FILE_LIMITS.maxBytes;
      if (size > cap) refuse("too_large");
      const contentType = lower(r.headers ?? {})["content-type"];
      saved.push({
        bindingRef: slot.bindingRef, key: slot.key, saveRef: String(p.saveTo), url: req.url, status: r.status, body, size,
        ...(contentType !== undefined ? { contentType } : {}),
      });
      return { status: r.status, headers: r.headers ?? {}, size };
    }
    if (p.bodyFile !== undefined) {
      const upload: HarnessUpload = { url: req.url, method: String(p.method ?? "GET"), file: fileOf(p.bodyFile) };
      uploads.push(upload);
      return answer({ upload });
    }
    if (Array.isArray(p.multipart)) {
      const parts = p.multipart.map((part: unknown) => {
        const x = isRecord(part) ? part : {};
        return x.fileRef !== undefined
          ? { name: String(x.name), filename: String(x.filename ?? ""), file: fileOf(x.fileRef) }
          : { name: String(x.name), value: String(x.value ?? "") };
      });
      const upload: HarnessUpload = { url: req.url, method: String(p.method ?? "GET"), parts };
      uploads.push(upload);
      return answer({ upload });
    }
    return answer({});
  }

  const send = (msg: Record<string, unknown>): void => {
    const copy = json({ jsonrpc: "2.0", ...msg });
    toPlugin.push(copy);
    queueMicrotask(() => end.receive(copy));
  };

  const end: PluginEndpoint = plugin.connect({
    send(raw) {
      const msg = json(raw);
      if (!isRecord(msg)) return;
      if (JSON.stringify(msg).length > PLUGIN_LIMITS.messageBytes) throw new Error("harness: a message over the protocol's 1 MB");
      if (msg.method === undefined) {
        const w = typeof msg.id === "number" ? waiting.get(msg.id) : undefined;
        if (w === undefined) return;
        waiting.delete(msg.id as number);
        if (isRecord(msg.error)) {
          const data = isRecord(msg.error.data) ? msg.error.data : {};
          w.reject(new PluginError(typeof data.code === "string" ? data.code : String(msg.error.message), data));
        } else {
          w.resolve(msg.result);
        }
        return;
      }
      const id = msg.id;
      void host(String(msg.method), isRecord(msg.params) ? msg.params : {}).then(
        (result) => { if (id !== undefined) send({ id, result }); },
        (e: unknown) => {
          const data = e instanceof PluginError ? e.data : { code: "error" };
          if (id !== undefined) send({ id, error: { code: -32000, message: data.code, data } });
        },
      );
    },
  });

  function call(method: string, params: Record<string, unknown>): Promise<unknown> {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject });
      send({ id, method, params });
    });
  }

  return {
    async start() {
      const readyNow = new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("harness: no ready within readyTimeoutMs")), PLUGIN_LIMITS.readyTimeoutMs);
        onReady = () => { clearTimeout(timer); resolve(); };
      });
      await call("initialize", { api: PLUGIN_API_VERSION, pluginId: opts.pluginId, grants });
      await readyNow;
    },
    get ready() { return ready; },
    registered, posts, fetches, logs, oauthCalls, cloudCalls, kv, saved, uploads,
    lastPost: () => results.at(-1),
    call,
    callTool: (name, input, c = { agent: "ag_test" }) => call("tool.call", { name, input, call: c }) as Promise<PluginHostCalls["tool.call"][1]>,
    async hook(path, req = {}) {
      // §3.4: a path a granted channel uses is reached only through a binding's own URL.
      if ((grants.ports.channels ?? []).some((e) => e.hook === path)) return { status: 404 };
      const headers = req.headers ?? {};
      const body = req.body ?? "";
      const requestId = newRequest(undefined, headers, body);
      return call("hook.request", { path, headers, body, requestId }) as Promise<PluginHostCalls["hook.request"][1]>;
    },
    notify: (id, personRef, notice) => call("notify.send", { id, personRef, notice }) as Promise<PluginHostCalls["notify.send"][1]>,
    bindings, deliveries, verifies, toPlugin,
    pairingCode(channel, o = {}) {
      const code = newCode();
      newBinding(channel, { code, secrets: { ...o.secrets } });
      return code;
    },
    bind(b) {
      return newBinding(b.channel, {
        state: "on", tenant: b.tenant, group: b.group, secrets: { ...b.secrets }, block: [...(b.block ?? [])], ...(b.allow !== undefined ? { allow: [...b.allow] } : {}),
      });
    },
    async channelHook(hookKey, req = {}) {
      const row = bindings.find((b) => b.hookKey === hookKey && b.state !== "revoked");
      const path = row !== undefined ? channelEntry(row.channel)?.hook : undefined;
      if (row === undefined || path === undefined) return { status: 404 };
      const headers = lower(req.headers ?? {});
      const body = req.body ?? "";
      const requestId = newRequest(row.bindingRef, headers, body);
      return call("hook.request", { path, bindingRef: row.bindingRef, requestId, headers, body }) as Promise<PluginHostCalls["hook.request"][1]>;
    },
    async reply(bindingRef, r) {
      const row = bindings.find((b) => b.bindingRef === bindingRef);
      if (row === undefined) throw new Error(`harness: no binding ${bindingRef}`);
      if (row.state === "revoked") return { dropped: "revoked" as const };
      const thread = r.thread ?? deliveries.filter((d) => d.bindingRef === bindingRef).at(-1)?.thread;
      if (thread === undefined) throw new Error("harness: nothing to reply to");
      const replyTo = threadLast.get(`${bindingRef}\n${thread}`) ?? "";
      // #1794 §6.1 step 1: without `files.out` on the entry, core sends the text only and marks each file files_off; the plugin
      // never sees the files.
      const out = channelEntry(row.channel)?.files?.out === true;
      if (!out && (r.files ?? []).length > 0) {
        const res = await (call("channel.reply", {
          bindingRef, group: row.group ?? "", replyTo, threadRef: thread, text: r.text, key: String(++seq), ...(r.mode !== undefined ? { mode: r.mode } : {}),
        }) as Promise<PluginHostCalls["channel.reply"][1]>);
        return "ok" in res ? { ok: true as const, files: (r.files ?? []).map(() => ({ error: "files_off" })) } : res;
      }
      // #1794 §6: each file gets a ref good only while this reply is out.
      const refs = (r.files ?? []).map((file) => {
        const fileRef = newRef("fr");
        fileRefs.set(fileRef, { bindingRef, file });
        return { fileRef, name: file.name, size: Buffer.byteLength(file.body), contentType: file.contentType };
      });
      try {
        return await (call("channel.reply", {
          bindingRef, group: row.group ?? "", replyTo, threadRef: thread, text: r.text, key: String(++seq), ...(refs.length > 0 ? { files: refs } : {}), ...(r.mode !== undefined ? { mode: r.mode } : {}),
        }) as Promise<PluginHostCalls["channel.reply"][1]>);
      } finally {
        for (const f of refs) fileRefs.delete(f.fileRef);
      }
    },
    async fileGet(bindingRef, key, o) {
      const row = bindings.find((b) => b.bindingRef === bindingRef);
      if (row === undefined) throw new Error(`harness: no binding ${bindingRef}`);
      const saveRef = newRef("sv");
      // #1794 §4 step 1: without `files.in` on the entry there is no download, and the plugin isn't woken.
      if (channelEntry(row.channel)?.files?.in !== true) return { error: { code: "files_off" }, saveRef };
      slots.set(saveRef, { bindingRef, key, at: now(), used: false });
      const r = await (call("channel.file_get", { bindingRef, key, saveRef, ...(o?.mode === "cloud" ? { mode: "cloud" } : {}) }) as Promise<PluginHostCalls["channel.file_get"][1]>);
      return { ...r, saveRef };
    },
    async revoke(bindingRef) {
      const row = bindings.find((b) => b.bindingRef === bindingRef);
      if (row === undefined) throw new Error(`harness: no binding ${bindingRef}`);
      row.state = "revoked";
      return call("channel.unbound", { bindingRef }) as Promise<PluginHostCalls["channel.unbound"][1]>;
    },
    jwks: {
      sign(claims = {}, o = {}) {
        const k = keyPair();
        const alg = o.alg ?? "RS256";
        const iss = (grants.ports.channels ?? []).find((e) => e.jwt !== undefined)?.jwt?.issuer;
        const secs = Math.floor(now() / 1000);
        const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
        const input = `${b64({ alg, typ: "JWT", kid: o.kid ?? k.kid, ...o.header })}.${b64({ ...(iss !== undefined ? { iss } : {}), iat: secs, exp: secs + 300, ...claims })}`;
        const sig = alg === "none" ? ""
          : alg === "HS256" ? createHmac("sha256", k.pub.export({ type: "spki", format: "pem" })).update(input).digest("base64url")
          : rsaSign("RSA-SHA256", Buffer.from(input), k.priv).toString("base64url");
        return `${input}.${sig}`;
      },
      rotate() { jwksKey = undefined; keyPair(); },
      fail(on = true) { jwksFailed = on; },
      get kid() { return keyPair().kid; },
    },
    asPlugin: (method, params) => host(method, json(params) as Record<string, unknown>),
  };
}

/**
 * #1795 §14.6(c) [automapal-orcie-be-4]: a stand-in for a vendor's token endpoint, for tests of `oauth.token` (the host's) or of a
 * plugin's own code. It takes the jwt-bearer form the host sends and answers like a real one: 400 unless the grant type is right,
 * the RS256 signature checks against `publicKey`, `aud` is `tokenUrl`, `iss` and `sub` are the client id, `exp` is in the future
 * (at most 300 s after `iat`), and `scope` is one of `scopes`. A good assertion gets `{access_token, token_type:"Bearer", expires_in}`.
 */
export interface FakeTokenEndpoint {
  /** Answer one POSTed form body. */
  handle(body: string): { status: number; body: string };
  /** Each assertion it accepted, decoded. */
  readonly accepted: { header: Record<string, unknown>; claims: Record<string, unknown>; accessToken: string }[];
}
export function fakeTokenEndpoint(o: {
  publicKey: string | KeyObject; tokenUrl: string; scopes: readonly string[]; clientId?: string; expiresIn?: number; now?: () => number;
}): FakeTokenEndpoint {
  const key = typeof o.publicKey === "string" ? createPublicKey(o.publicKey) : o.publicKey;
  const now = o.now ?? Date.now;
  const accepted: FakeTokenEndpoint["accepted"] = [];
  const no = (error: string) => ({ status: 400, body: JSON.stringify({ error }) });
  const part = (s: string | undefined): Record<string, unknown> | undefined => {
    try { const v = JSON.parse(Buffer.from(s ?? "", "base64url").toString("utf8")) as unknown; return isRecord(v) ? v : undefined; } catch { return undefined; }
  };
  return {
    accepted,
    handle(body) {
      const form = new URLSearchParams(body);
      if (form.get("grant_type") !== "urn:ietf:params:oauth:grant-type:jwt-bearer") return no("unsupported_grant_type");
      const parts = (form.get("assertion") ?? "").split(".");
      if (parts.length !== 3) return no("invalid_grant");
      const header = part(parts[0]), claims = part(parts[1]);
      if (!header || !claims || header["alg"] !== "RS256") return no("invalid_grant");
      if (!verifySignature("sha256", Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2]!, "base64url"))) return no("invalid_grant");
      const t = Math.floor(now() / 1000);
      const iat = claims["iat"], exp = claims["exp"];
      if (claims["aud"] !== o.tokenUrl || typeof iat !== "number" || typeof exp !== "number" || exp <= t || exp - iat > 300) return no("invalid_grant");
      if (typeof claims["iss"] !== "string" || claims["iss"] !== claims["sub"] || (o.clientId !== undefined && claims["iss"] !== o.clientId)) return no("invalid_client");
      if (typeof claims["scope"] !== "string" || !o.scopes.includes(claims["scope"])) return no("invalid_scope");
      const accessToken = `ya.${randomBytes(18).toString("base64url")}`;
      accepted.push({ header, claims, accessToken });
      return { status: 200, body: JSON.stringify({ access_token: accessToken, token_type: "Bearer", expires_in: o.expiresIn ?? 3600 }) };
    },
  };
}
