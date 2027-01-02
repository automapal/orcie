// C0 (D40): the instance's side of sign-in through the Automapal cloud. The cloud's endpoints (docs/design/cloud-connect.md, C0 endpoints):
//   GET  {cloud}/api/v1/keys                    -> the root-signed signing-key list (a compact JWS, text)
//   GET  {cloud}/signin?...                     the browser goes here; the cloud runs Google and sends it back with a code
//   POST {cloud}/api/v1/signin/exchange         {instance_id, code, nonce, iat}, signed with the instance key -> {assertion}
// The assertion never passes through the browser: the instance fetches it with the one-time code, server to server.
// Only the pinned cloud address is ever called, with no redirects followed.
import { createPublicKey, randomBytes, sign, type KeyObject } from "node:crypto";
import { verifyPushEnvelope, type PushClaims } from "../domain/cloud-push.js";
import type { CloudCallSend, SharedBinding } from "../domain/cloud-call.js";
import { PLUGIN_CLOUD_CALL_LIMITS, type PluginCloudCallRequest } from "@orcie/contract";
import { acceptsKeyList, liveKeys, verifyAssertion, verifyKeyList, type CloudClaims, type Checked, type KeyList, type Purpose } from "../domain/cloud-signin.js";
import type { CloudStore } from "./sqlite-cloud.js";

export const CLOUD_URL = "https://orcie.automapal.com";
/** The relay's tunnel endpoint (C1): an instance with a claimed name keeps its tunnel open here. Pinned like CLOUD_URL; the
 *  relay serves it under its own ORCIE_RELAY_TUNNEL_HOST. */
export const RELAY_URL = "https://relay.orcie.automapal.com";
/** The cloud's root public key (raw Ed25519, base64url), pinned in each release and never fetched (D70). Changing the root
 *  means a new release; there is no override. The cloud gets the same value through ORCIE_CLOUD_ROOT_PUBLIC. */
export const CLOUD_ROOT_PUBLIC = "EZK7a6Alm5uyYTnx7QaXgef-U-WwC_27TSKfWjqaEbk";
export function pinnedCloudRoot(): KeyObject {
  return createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: CLOUD_ROOT_PUBLIC }, format: "jwk" });
}
const REFRESH_MS = 5 * 60_000;
const MAX_BYTES = 64 * 1024;

export interface CloudSignIn {
  /** This instance's id at the cloud, if registered. */
  instanceId(): string | undefined;
  /** Google is offered only while registered and holding a root-verified list with a live key. Never calls the cloud. */
  available(): boolean;
  /** Where to send the browser to sign in or link. */
  authorizeUrl(p: { purpose: Purpose; state: string; nonce: string; redirectUri: string }): string;
  /** Trades the one-time code for the assertion and checks it. `cloud_unreachable` if the cloud can't be reached. */
  /** `idToken`: Google's own ID token when the cloud passed it along (D94); the caller checks it before trusting any of it. */
  exchange(p: { code: string; purpose: Purpose; nonce: string }): Promise<Checked<CloudClaims & { idToken?: string }>>;
  /** Fetches the key list: at most once in 5 minutes (the background job and an unknown kid share that window). */
  refreshKeys(): Promise<void>;
  /** Q150c (#2038 §5): checks a chat push envelope against the held live keys, spending its jti. Unset on a fake. */
  verifyPush?(token: string, body: Buffer): Checked<PushClaims>;
  /** Q150c (#2038 §6.1): asks the cloud to make a provider call for a shared-mode binding, signed with the instance key. Unset on a fake. */
  chatCall?(b: SharedBinding, req: PluginCloudCallRequest): Promise<CloudCallSend>;
  /** Q159 (#2038 §4): registers a pairing code's hash with the cloud, live until `expS` (epoch seconds, at most 10 minutes out). Unset on a fake. */
  chatCode?(provider: string, codeHash: string, expS: number): Promise<ChatCodeAnswer>;
  /** Q159 (#2038 §4): core paired `space`; the cloud writes its map row to `bindingRef`. Unset on a fake. */
  chatBind?(provider: string, space: string, bindingRef: string): Promise<ChatBindAnswer>;
  /** Q159 (#2038 §4): core unpaired `space`; `deleted` or `unknown` (the cloud had no row) are both done. Unset on a fake. */
  chatUnbind?(provider: string, space: string): Promise<ChatUnbindAnswer>;
  /**
   * Registration, step 1: sends the instance's public key; returns where the owner approves (on the cloud, after Google) and a
   * `finish` that proves the key by signing the challenge and stores the instance id once the owner has approved.
   */
  register(name?: string): Promise<{ ok: true; approveUrl: string; finish(): Promise<"registered" | "waiting" | "refused" | "cloud_unreachable"> } | { ok: false; reason: "cloud_unreachable" | "refused" }>;
  /** D94: the Connect screen's inline check. Unsigned; sends this instance's public key so its own name counts as free. */
  /** `anonymous`: asked without this instance's key, so its own name reads as taken (D99: whether the cloud knows the name at all). */
  nameAvailable(name: string, opts?: { anonymous?: boolean }): Promise<NameAvailability | undefined>;
  /**
   * D94 (on D84's signed register): registers this instance under `name` with the owner's Google sign-in, carrying `nonce`, which
   * Google puts into the ID token. `finish` polls once; on `registered` it returns Google's ID token for the caller to check and
   * stores nothing: the caller binds the owner and stores the registration, or deletes it at the cloud.
   */
  connect(name: string, nonce: string): Promise<{ ok: true; approveUrl: string; /** D143: the code the owner types at the cloud's /link, and that page's plain address (never with the code or a flow in it). */ userCode?: string; linkUrl?: string; finish(): Promise<ConnectPoll> } | { ok: false; reason: "cloud_unreachable" | "refused" | "rate_limited" }>;
  /** C1: claims a name; the owner approves it on the cloud's /approve. */
  claimName(name: string): Promise<{ ok: true; requestId: string; approveUrl: string } | { ok: false; code: NameClaimRefusal }>;
  /** C1: how the claim went. `changed`: the instance had another name, so every session ends. */
  /**
   * Disconnect: tells the cloud to delete this instance (signed with its key, a fresh time and nonce). `deleted`, or `unknown` when
   * the cloud has no such instance (nothing left to delete); anything else is `retry`. Takes the id because the registration is
   * already cleared locally by then.
   */
  deregister(instanceId: string, o?: { freeName?: boolean }): Promise<{ result: "deleted" | "unknown" } | { result: "retry"; reason: DisconnectReason }>;
  /** D97(a) slice 3: orders a certificate for the active name with this CSR (signed, a fresh time and nonce). */
  orderCert(name: string, csrPem: string, opts?: { readonly lan?: boolean }): Promise<CertOrderAnswer>;
  /** D144: tells the cloud this server's private home-network addresses (signed); it writes the A records of `<name>.lan.…` when they changed. */
  reportLanAddresses(name: string, addresses: readonly string[]): Promise<LanReportAnswer>;
  /** #3242: tells the cloud the full set of members' pairwise cloud subs (signed), so their cloud home lists this space. */
  reportMembers(subs: readonly string[]): Promise<MemberReportAnswer>;
  /** D97(a) slice 3: how an order is going (signed GET). */
  pollCert(orderId: string): Promise<CertPollAnswer>;
  completeName(requestId: string): Promise<{ kind: "waiting" } | { kind: "approved"; name: string; changed: boolean } | { kind: "refused"; code: string } | { kind: "cloud_unreachable" }>;
}
export type ChatCodeAnswer = { kind: "ok" } | { kind: "too_many_codes" | "duplicate" | "refused" | "cloud_unreachable" };
export type ChatBindAnswer = { kind: "ok" } | { kind: "not_pending" | "space_taken" | "too_many_spaces" | "refused" | "cloud_unreachable" };
export type ChatUnbindAnswer = { kind: "deleted" | "unknown" | "refused" | "cloud_unreachable" };
export type LanReportAnswer = { kind: "ok" } | { kind: "rate_limited"; retryAfterS: number } | { kind: "refused"; code: string } | { kind: "cloud_unreachable" };
export type MemberReportAnswer = LanReportAnswer;
export type CertOrderAnswer = { kind: "accepted"; orderId: string; /** D144: past the week's cap the cloud queues the order; when it expects to start it (epoch seconds). */ readyBy?: number } | { kind: "busy" } | { kind: "rate_limited"; retryAfterS: number } | { kind: "refused"; code: string } | { kind: "cloud_unreachable" };
export type CertPollAnswer = { kind: "pending" } | { kind: "queued"; readyBy: number } | { kind: "done"; chainPem: string } | { kind: "failed"; code: "acme_failed" | "acme_timeout" } | { kind: "unknown" } | { kind: "cloud_unreachable" };
export type DisconnectReason = "cloud_unreachable" | "request_expired" | "cloud_not_updated" | "cloud_refused";
export type ConnectPoll =
  | { kind: "waiting" }
  | { kind: "registered"; instanceId: string; name: string; idToken: string }
  | { kind: "refused" | "name_taken" | "expired" | "cloud_unreachable" };
export type NameAvailability = { available: true } | { available: false; reason: "taken" | "held" | "reserved" | "invalid" };
export type NameClaimRefusal = "name_invalid" | "name_reserved" | "name_taken" | "name_held" | "not_registered" | "cloud_unreachable" | "refused";

async function capped(r: Response, max = MAX_BYTES): Promise<string | undefined> {
  if (Number(r.headers.get("content-length") ?? "0") > max || !r.body) { await r.body?.cancel().catch(() => undefined); return r.body ? undefined : ""; }
  const reader = r.body.getReader(); const parts: Uint8Array[] = []; let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > max) { await reader.cancel().catch(() => undefined); return undefined; }
    parts.push(value);
  }
  return Buffer.concat(parts).toString("utf8");
}

/** What the instance key signs is labelled, so a signature for one purpose is never valid for another (QA on C0). */
export const SIGN_REGISTER = "orcie-c0-register\n";
export const SIGN_EXCHANGE = "orcie-c0-exchange\n";
export const SIGN_CLAIM = "orcie-c1-claim\n";
export const SIGN_DELETE = "orcie-c1-delete\n";
export const SIGN_CERT = "orcie-c1-cert\n";
export const SIGN_CERT_GET = "orcie-c1-cert-get\n";
export const SIGN_LAN_ADDRESS = "orcie-d144-lan-address\n";
export const SIGN_D84_REGISTER = "orcie-d84-register\n";
export const SIGN_MEMBERS = "orcie-3242-members\n";
export const SIGN_CHAT_CALL = "orcie-c1-chat-call\n";
export const SIGN_CHAT_CODE = "orcie-c1-chat-code\n";
export const SIGN_CHAT_BIND = "orcie-c1-chat-bind\n";
export const SIGN_CHAT_UNBIND = "orcie-c1-chat-unbind\n";
/** A chat call's answer wraps the body in JSON: room for the escaping, and base64 for media. */
const CHAT_CALL_MAX = { body: 2 * PLUGIN_CLOUD_CALL_LIMITS.bodyBytes + 65_536, media: Math.ceil((PLUGIN_CLOUD_CALL_LIMITS.mediaBytes * 4) / 3) + 65_536 };
const HTTP_STATUS = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 100 && v <= 599;
const REQUEST_ID = /^[A-Za-z0-9_-]{1,128}$/;
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/; // 32 bytes, base64url

export function createCloudSignIn(o: {
  store: CloudStore;
  /** The cloud's root key, pinned in the release (never fetched). */
  root: KeyObject;
  /** The instance's own Ed25519 private key (the C2 peer identity key). */
  instanceKey: KeyObject;
  /** Its public key, raw 32 bytes. */
  instancePublic: Buffer;
  nowS(): number;
  nowMs(): number;
  fetch?: typeof fetch;
  /** Only for tests: a fake cloud. */
  base?: string;
  onKeyListRefused?(reason: string): void;
  /** D92: the cloud's issuer when it isn't the pinned one (a self-hosted cloud's own origin). */
  issuer?: string;
}): CloudSignIn {
  const base = (o.base ?? CLOUD_URL).replace(/\/+$/, "");
  const doFetch = o.fetch ?? fetch;
  let parsed: { token: string; list: KeyList } | undefined;
  let lastTry = -Infinity;
  let pending: Promise<void> | undefined;
  const held = (): KeyList | undefined => {
    const h = o.store.keyList();
    if (!h) return undefined;
    if (parsed?.token === h.token) return parsed.list;
    // Re-checked on load: a list written to the database by anything but this code is still only taken with the root's signature.
    const r = verifyKeyList(h.token, o.root, o.nowS(), undefined, o.issuer);
    if (!r.ok || r.value.version !== h.version) return undefined;
    parsed = { token: h.token, list: r.value };
    return r.value;
  };
  const refresh = async () => {
    lastTry = o.nowMs();
    let token: string | undefined;
    try {
      const r = await doFetch(`${base}/api/v1/keys`, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(10_000), headers: { accept: "application/jose" } });
      if (r.status !== 200) { await r.body?.cancel().catch(() => undefined); return; }
      token = (await capped(r))?.trim();
    } catch { return; }
    if (!token) return;
    const v = verifyKeyList(token, o.root, o.nowS(), undefined, o.issuer);
    if (!v.ok) { o.onKeyListRefused?.(v.reason); return; }
    const h = o.store.keyList();
    const highest = Math.max(o.store.highestVersion(), h?.version ?? 0);
    if (!acceptsKeyList(h ? { version: highest, token: h.token } : highest > 0 ? { version: highest, token: "" } : undefined, { version: v.value.version, token })) { o.onKeyListRefused?.("rollback"); return; }
    if (h?.token === token) return;
    o.store.setKeyList({ version: v.value.version, token });
    parsed = { token, list: v.value };
  };
  /** A C1 call signed with the instance key over SIGN_CLAIM + the raw body. Status 0: the cloud couldn't be reached. */
  const signedPost = async (path: string, body: Record<string, unknown>, label = SIGN_CLAIM, max = MAX_BYTES): Promise<{ status: number; json?: Record<string, unknown> }> => {
    const raw = JSON.stringify(body);
    try {
      const r = await doFetch(`${base}${path}`, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(15_000),
        headers: { "content-type": "application/json", "orcie-instance-signature": sign(null, Buffer.from(label + raw), o.instanceKey).toString("base64url") }, body: raw });
      const text = await capped(r, max);
      let json: unknown; try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined; }
      return { status: r.status, ...(typeof json === "object" && json !== null && !Array.isArray(json) ? { json: json as Record<string, unknown> } : {}) };
    } catch { return { status: 0 }; }
  };
  const api: CloudSignIn = {
    instanceId: () => o.store.registration()?.instanceId,
    async nameAvailable(name, opts) {
      const q = new URLSearchParams(opts?.anonymous ? { name } : { name, key: o.instancePublic.toString("base64url") });
      try {
        const r = await doFetch(`${base}/api/v1/name-check?${q}`, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(5_000) });
        const text = await capped(r);
        if (r.status !== 200 || !text) return undefined;
        const j = JSON.parse(text) as Record<string, unknown>;
        // Only an answer for exactly this name, in the known shape; anything else is "can't tell".
        if (j["name"] !== name || typeof j["available"] !== "boolean") return undefined;
        if (j["available"]) return { available: true };
        const reason = j["reason"];
        return reason === "taken" || reason === "held" || reason === "reserved" || reason === "invalid" ? { available: false, reason } : undefined;
      } catch { return undefined; }
    },
    available: () => api.instanceId() !== undefined && liveKeys(held(), o.nowS()).length > 0,
    verifyPush(token, body) {
      const instanceId = api.instanceId();
      if (!instanceId) return { ok: false, reason: "aud" };
      return verifyPushEnvelope(token, body, { ...(o.issuer ? { issuer: o.issuer } : {}), keys: liveKeys(held(), o.nowS()), instanceId, nowS: o.nowS(), useJti: (j, exp) => o.store.useJti(j, exp, o.nowS()) });
    },
    async chatCall(b, req) {
      const instanceId = api.instanceId();
      if (!instanceId) return { kind: "error", code: "cloud_refused" };
      // The cloud's wire (cloud chat-google.ts call()): body is a JSON object, and there is no media field (the cloud tells a
      // download from the media/ path); it answers {status, content_type, body (base64url)} whatever the body is.
      let body: unknown;
      if (req.body !== undefined) {
        try { body = JSON.parse(req.body); } catch { return { kind: "error", code: "bad_params" }; }
        if (typeof body !== "object" || body === null || Array.isArray(body)) return { kind: "error", code: "bad_params" };
      }
      const r = await signedPost("/api/v1/chat/call", { instance_id: instanceId, provider: b.provider, space: b.space, binding_ref: b.bindingRef, method: req.method, path: req.path,
        ...(req.query ? { query: req.query } : {}), ...(body !== undefined ? { body } : {}),
        // Q163 [automapal-orcie-be-2]: the upload part, the one `media` the cloud takes, with its data as unpadded base64url.
        ...(req.upload ? { media: { content_type: req.upload.content_type, data: Buffer.from(req.upload.data, "base64").toString("base64url") } } : {}),
        nonce: randomBytes(18).toString("base64url"), iat: o.nowS() }, SIGN_CHAT_CALL, req.media ? CHAT_CALL_MAX.media : CHAT_CALL_MAX.body);
      if (r.status === 0 || r.status >= 500) return { kind: "error", code: "cloud_unreachable" };
      if (r.status === 429) return { kind: "error", code: "rate_limited" };
      if (r.status === 403 && r.json?.["error"] === "path_not_allowed") return { kind: "error", code: "path_not_allowed" };
      if (r.status !== 200) return { kind: "error", code: "cloud_refused" };
      const status = r.json?.["status"], got = r.json?.["body"], ct = r.json?.["content_type"];
      if (!HTTP_STATUS(status) || typeof got !== "string" || !/^[A-Za-z0-9_-]*$/.test(got) || (ct !== undefined && (typeof ct !== "string" || ct.length > 200))) return { kind: "error", code: "bad_response" };
      const headers: Record<string, string> = typeof ct === "string" && ct !== "" ? { "content-type": ct } : {};
      const raw = Buffer.from(got, "base64url");
      return { kind: "ok", status, headers, body: req.media ? raw.toString("base64") : raw.toString("utf8") };
    },
    // Q159: the cloud's wire is chat-google.ts registerCode / bind / unbind. A 5xx or no answer is `cloud_unreachable`.
    async chatCode(provider, codeHash, expS) {
      const instanceId = api.instanceId();
      if (!instanceId) return { kind: "refused" };
      const r = await signedPost("/api/v1/chat/codes", { instance_id: instanceId, provider, code_hash: codeHash, exp: expS, nonce: randomBytes(18).toString("base64url"), iat: o.nowS() }, SIGN_CHAT_CODE);
      if (r.status === 0 || r.status >= 500) return { kind: "cloud_unreachable" };
      if (r.status === 200 && r.json?.["ok"] === true) return { kind: "ok" };
      if (r.status === 429 && r.json?.["error"] === "too_many_codes") return { kind: "too_many_codes" };
      if (r.status === 409 && r.json?.["error"] === "duplicate") return { kind: "duplicate" };
      return { kind: "refused" };
    },
    async chatBind(provider, space, bindingRef) {
      const instanceId = api.instanceId();
      if (!instanceId) return { kind: "refused" };
      const r = await signedPost("/api/v1/chat/spaces", { instance_id: instanceId, provider, space, binding_ref: bindingRef, nonce: randomBytes(18).toString("base64url"), iat: o.nowS() }, SIGN_CHAT_BIND);
      if (r.status === 0 || r.status >= 500) return { kind: "cloud_unreachable" };
      if (r.status === 200 && r.json?.["ok"] === true) return { kind: "ok" };
      if (r.status === 404) return { kind: "not_pending" };
      if (r.status === 409 && r.json?.["error"] === "space_taken") return { kind: "space_taken" };
      if (r.status === 429 && r.json?.["error"] === "too_many_spaces") return { kind: "too_many_spaces" };
      return { kind: "refused" };
    },
    async chatUnbind(provider, space) {
      const instanceId = api.instanceId();
      if (!instanceId) return { kind: "refused" };
      const r = await signedPost("/api/v1/chat/spaces/delete", { instance_id: instanceId, provider, space, nonce: randomBytes(18).toString("base64url"), iat: o.nowS() }, SIGN_CHAT_UNBIND);
      if (r.status === 0 || r.status >= 500) return { kind: "cloud_unreachable" };
      if (r.status === 200 && r.json?.["deleted"] === true) return { kind: "deleted" };
      if (r.status === 404) return { kind: "unknown" };
      return { kind: "refused" };
    },
    authorizeUrl(p) {
      const q = new URLSearchParams({ instance: api.instanceId() ?? "", purpose: p.purpose, state: p.state, nonce: p.nonce, redirect_uri: p.redirectUri });
      return `${base}/signin?${q}`;
    },
    async refreshKeys() {
      if (pending) return pending;
      if (o.nowMs() - lastTry < REFRESH_MS) return;
      pending = refresh().finally(() => { pending = undefined; });
      return pending;
    },
    async register(name) {
      const post = async (path: string, body: unknown): Promise<{ status: number; json?: Record<string, unknown> }> => {
        const r = await doFetch(`${base}${path}`, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(15_000), headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        if (r.status !== 200) { await r.body?.cancel().catch(() => undefined); return { status: r.status }; }
        const text = await capped(r);
        let json: unknown; try { json = text === undefined ? undefined : JSON.parse(text); } catch { json = undefined; }
        return { status: 200, ...(typeof json === "object" && json !== null && !Array.isArray(json) ? { json: json as Record<string, unknown> } : {}) };
      };
      let start;
      try { start = await post("/api/v1/instances", { public_key: o.instancePublic.toString("base64url"), ...(name ? { name } : {}) }); } catch { return { ok: false, reason: "cloud_unreachable" }; }
      if (start.status >= 500) return { ok: false, reason: "cloud_unreachable" };
      const requestId = start.json?.["request_id"], challenge = start.json?.["challenge"], approve = start.json?.["approve_url"];
      // The approval page must be the cloud's own: the owner signs in with Google there.
      let approveUrl: URL | undefined;
      try { approveUrl = typeof approve === "string" ? new URL(approve) : undefined; } catch { approveUrl = undefined; }
      if (typeof requestId !== "string" || !REQUEST_ID.test(requestId) || typeof challenge !== "string" || !CHALLENGE.test(challenge) || !approveUrl || approveUrl.origin !== new URL(base).origin) return { ok: false, reason: "refused" };
      const signature = sign(null, Buffer.from(SIGN_REGISTER + challenge), o.instanceKey).toString("base64url");
      return {
        ok: true, approveUrl: approveUrl.toString(),
        async finish() {
          let r;
          try { r = await post(`/api/v1/instances/${requestId}/complete`, { signature }); } catch { return "cloud_unreachable"; }
          if (r.status === 202 || r.status === 409 || r.status === 425) return "waiting"; // not approved yet
          if (r.status >= 500) return "cloud_unreachable";
          const id = r.json?.["instance_id"];
          if (r.status !== 200 || typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) return "refused";
          o.store.setRegistration({ instanceId: id, registeredAt: new Date(o.nowMs()).toISOString() });
          lastTry = -Infinity; // fetch the key list now
          await api.refreshKeys();
          return "registered";
        },
      };
    },
    async connect(name, nonce) {
      const pk = o.instancePublic.toString("base64url"), iat = o.nowS();
      const sig = sign(null, Buffer.from(`${SIGN_D84_REGISTER}${pk}\n${name}\n${nonce}\n${iat}`), o.instanceKey).toString("base64url");
      const post = async (path: string, body: unknown): Promise<{ status: number; json?: Record<string, unknown> }> => {
        try {
          const r = await doFetch(`${base}${path}`, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(15_000), headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
          const text = await capped(r);
          let json: unknown; try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined; }
          return { status: r.status, ...(typeof json === "object" && json !== null && !Array.isArray(json) ? { json: json as Record<string, unknown> } : {}) };
        } catch { return { status: 0 }; }
      };
      const start = await post("/api/v1/instances", { public_key: pk, name, nonce, iat, sig });
      if (start.status === 0 || start.status >= 500) return { ok: false, reason: "cloud_unreachable" };
      if (start.status === 429) return { ok: false, reason: "rate_limited" };
      const requestId = start.json?.["request_id"], challenge = start.json?.["challenge"], approve = start.json?.["approve_url"];
      let approveUrl: URL | undefined;
      try { approveUrl = typeof approve === "string" ? new URL(approve) : undefined; } catch { approveUrl = undefined; }
      // The Google step must be the cloud's own page, opened by its one-time link (never a bare request id).
      if (start.status !== 200 || typeof requestId !== "string" || !REQUEST_ID.test(requestId) || typeof challenge !== "string" || !CHALLENGE.test(challenge)
        || !approveUrl || approveUrl.origin !== new URL(base).origin || !approveUrl.searchParams.get("t")) return { ok: false, reason: "refused" };
      const signature = sign(null, Buffer.from(SIGN_REGISTER + challenge), o.instanceKey).toString("base64url");
      const uc = start.json?.["user_code"];
      const userCode = typeof uc === "string" && /^[BCDFGHJKMNPQRSTVWXZ]{4}-[BCDFGHJKMNPQRSTVWXZ]{4}$/.test(uc) ? uc : undefined;
      return {
        ok: true, approveUrl: approveUrl.toString(), ...(userCode ? { userCode, linkUrl: `${new URL(base).origin}/link` } : {}),
        async finish(): Promise<ConnectPoll> {
          const r = await post(`/api/v1/instances/${requestId}/complete`, { signature });
          if (r.status === 0 || r.status >= 500) return { kind: "cloud_unreachable" };
          if (r.status === 202 || r.status === 429) return { kind: "waiting" };
          if (r.status === 409) return { kind: "name_taken" };
          if (r.status === 410) return { kind: "expired" };
          const id = r.json?.["instance_id"], got = r.json?.["name"], tok = r.json?.["id_token"];
          if (r.status !== 200 || typeof id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(id) || got !== name || typeof tok !== "string" || tok.length > 8192) return { kind: "refused" };
          return { kind: "registered", instanceId: id, name, idToken: tok };
        },
      };
    },
    async claimName(name) {
      const instanceId = api.instanceId();
      if (!instanceId) return { ok: false, code: "not_registered" };
      const r = await signedPost("/api/v1/names", { instance_id: instanceId, name, nonce: randomBytes(18).toString("base64url"), iat: o.nowS() });
      if (r.status === 0 || r.status >= 500) return { ok: false, code: "cloud_unreachable" };
      const err = r.json?.["error"];
      if (r.status === 409) return { ok: false, code: err === "name_held" ? "name_held" : "name_taken" };
      if (r.status === 400 && (err === "name_reserved" || err === "name_invalid")) return { ok: false, code: err };
      const requestId = r.json?.["request_id"], approve = r.json?.["approve_url"];
      let approveUrl: URL | undefined;
      try { approveUrl = typeof approve === "string" ? new URL(approve) : undefined; } catch { approveUrl = undefined; }
      // The approval page must be the cloud's own, as with registration.
      if (r.status !== 200 || typeof requestId !== "string" || !REQUEST_ID.test(requestId) || !approveUrl || approveUrl.origin !== new URL(base).origin) return { ok: false, code: "refused" };
      return { ok: true, requestId, approveUrl: approveUrl.toString() };
    },
    async reportLanAddresses(name, addresses) {
      const instanceId = api.instanceId();
      if (!instanceId) return { kind: "refused", code: "not_registered" };
      const r = await signedPost("/api/v1/names/lan-address", { instance_id: instanceId, name, addresses: [...addresses], nonce: randomBytes(18).toString("base64url"), iat: o.nowS() }, SIGN_LAN_ADDRESS);
      if (r.status === 0 || r.status >= 500) return { kind: "cloud_unreachable" };
      if (r.status === 200) return { kind: "ok" };
      if (r.status === 429) { const ra = Number(r.json?.["retry_after"]); return { kind: "rate_limited", retryAfterS: Number.isFinite(ra) && ra > 0 ? Math.min(ra, 86_400) : 600 }; }
      return { kind: "refused", code: typeof r.json?.["error"] === "string" ? String(r.json["error"]).slice(0, 40) : `http_${r.status}` };
    },
    async reportMembers(subs) {
      const instanceId = api.instanceId();
      if (!instanceId) return { kind: "refused", code: "not_registered" };
      const r = await signedPost("/api/v1/instances/members", { instance_id: instanceId, subs: [...subs], nonce: randomBytes(18).toString("base64url"), iat: o.nowS() }, SIGN_MEMBERS);
      if (r.status === 0 || r.status >= 500) return { kind: "cloud_unreachable" };
      if (r.status === 200) return { kind: "ok" };
      if (r.status === 429) { const ra = Number(r.json?.["retry_after"]); return { kind: "rate_limited", retryAfterS: Number.isFinite(ra) && ra > 0 ? Math.min(ra, 86_400) : 600 }; }
      return { kind: "refused", code: typeof r.json?.["error"] === "string" ? String(r.json["error"]).slice(0, 40) : `http_${r.status}` };
    },
    async orderCert(name, csrPem, opts) {
      const instanceId = api.instanceId();
      if (!instanceId) return { kind: "refused", code: "not_registered" };
      const r = await signedPost("/api/v1/certs", { instance_id: instanceId, name, csr: csrPem, ...(opts?.lan ? { lan: true } : {}), nonce: randomBytes(18).toString("base64url"), iat: o.nowS() }, SIGN_CERT);
      if (r.status === 0 || r.status >= 500) return { kind: "cloud_unreachable" };
      const id = r.json?.["order_id"];
      const readyBy = Number(r.json?.["ready_by"]);
      if (r.status === 202 && typeof id === "string" && /^[0-9a-f-]{36}$/.test(id)) return { kind: "accepted", orderId: id, ...(r.json?.["status"] === "queued" && Number.isFinite(readyBy) ? { readyBy } : {}) };
      if (r.status === 409 && r.json?.["error"] === "order_in_progress") return { kind: "busy" };
      if (r.status === 429) { const ra = Number(r.json?.["retry_after"]); return { kind: "rate_limited", retryAfterS: Number.isFinite(ra) && ra > 0 ? Math.min(ra, 8 * 86_400) : 3600 }; }
      return { kind: "refused", code: typeof r.json?.["error"] === "string" ? String(r.json["error"]).slice(0, 40) : `http_${r.status}` };
    },
    async pollCert(orderId) {
      const instanceId = api.instanceId();
      if (!instanceId || !/^[0-9a-f-]{36}$/.test(orderId)) return { kind: "unknown" };
      const iat = String(o.nowS());
      try {
        const r = await doFetch(`${base}/api/v1/certs/${orderId}`, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(15_000), headers: {
          "orcie-instance-id": instanceId, "orcie-instance-iat": iat,
          "orcie-instance-signature": sign(null, Buffer.from(`${SIGN_CERT_GET}${instanceId}\n${orderId}\n${iat}`), o.instanceKey).toString("base64url") } });
        const text = await capped(r);
        let j: Record<string, unknown> = {}; try { const v = text ? JSON.parse(text) : {}; if (v && typeof v === "object") j = v as Record<string, unknown>; } catch { /* not json */ }
        if (r.status === 202) return j["status"] === "queued" && Number.isFinite(Number(j["ready_by"])) ? { kind: "queued", readyBy: Number(j["ready_by"]) } : { kind: "pending" };
        if (r.status === 200 && typeof j["chain_pem"] === "string") return { kind: "done", chainPem: j["chain_pem"] };
        if (r.status === 404) return { kind: "unknown" };
        if (r.status === 502 || r.status === 504) return { kind: "failed", code: j["error"] === "acme_timeout" ? "acme_timeout" : "acme_failed" };
        return { kind: r.status >= 500 ? "cloud_unreachable" : "unknown" };
      } catch { return { kind: "cloud_unreachable" }; }
    },
    async deregister(instanceId, opts) {
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(instanceId)) return { result: "unknown" };
      const r = await signedPost("/api/v1/instances/delete", { instance_id: instanceId, nonce: randomBytes(18).toString("base64url"), iat: o.nowS(), ...(opts?.freeName ? { free_name: true } : {}) }, SIGN_DELETE);
      if (r.status === 200 && r.json?.["deleted"] === true) return { result: "deleted" };
      const err = r.json?.["error"];
      // Only the cloud's own "no such instance" means nothing is left to delete. Any other 404 (a cloud that doesn't have this
      // route yet answers a plain not_found) is a retry, or Disconnect would say "deleted" when nothing was.
      if (r.status === 404 && err === "unknown_instance") return { result: "unknown" };
      if (r.status === 0 || r.status >= 500) return { result: "retry", reason: "cloud_unreachable" };
      if (r.status === 400 && err === "request_expired") return { result: "retry", reason: "request_expired" }; // this Mac's clock is more than 5 minutes off
      return { result: "retry", reason: r.status === 404 ? "cloud_not_updated" : "cloud_refused" };
    },
    async completeName(requestId) {
      const instanceId = api.instanceId();
      if (!instanceId || !REQUEST_ID.test(requestId)) return { kind: "refused", code: "not_registered" };
      // The request id is in the signed body too, so a signed poll can't be replayed against another request.
      const r = await signedPost(`/api/v1/names/${requestId}/complete`, { instance_id: instanceId, request_id: requestId, nonce: randomBytes(18).toString("base64url"), iat: o.nowS() });
      if (r.status === 0 || r.status >= 500) return { kind: "cloud_unreachable" };
      if (r.status === 202) return { kind: "waiting" };
      const name = r.json?.["name"];
      if (r.status === 200 && typeof name === "string") return { kind: "approved", name, changed: r.json?.["name_changed"] === true };
      const err = r.json?.["error"];
      return { kind: "refused", code: typeof err === "string" && /^[a-z_]{1,32}$/.test(err) ? err : r.status === 403 ? "refused" : "not_found" };
    },
    async exchange(p) {
      const instanceId = api.instanceId();
      if (!instanceId) return { ok: false, reason: "not_registered" };
      // The nonce goes too: the cloud refuses a code whose /signin was given another one (the instance still checks the assertion's).
      const body = JSON.stringify({ instance_id: instanceId, code: p.code, nonce: p.nonce, iat: o.nowS() });
      let assertion: unknown, idToken: unknown;
      try {
        const r = await doFetch(`${base}/api/v1/signin/exchange`, {
          method: "POST", redirect: "manual", signal: AbortSignal.timeout(15_000),
          headers: { "content-type": "application/json", "orcie-instance-signature": sign(null, Buffer.from(SIGN_EXCHANGE + body), o.instanceKey).toString("base64url") },
          body,
        });
        if (r.status !== 200) { await r.body?.cancel().catch(() => undefined); return { ok: false, reason: r.status >= 500 ? "cloud_unreachable" : "exchange_refused" }; }
        const text = await capped(r);
        const j = text === undefined ? undefined : JSON.parse(text) as { assertion?: unknown; id_token?: unknown };
        assertion = j?.assertion; idToken = j?.id_token;
      } catch (e) {
        return { ok: false, reason: e instanceof SyntaxError ? "exchange_refused" : "cloud_unreachable" };
      }
      if (typeof assertion !== "string") return { ok: false, reason: "exchange_refused" };
      const check = (keys: KeyList | undefined) => verifyAssertion(assertion as string, { ...(o.issuer ? { issuer: o.issuer } : {}), keys: liveKeys(keys, o.nowS()), instanceId, purpose: p.purpose, nonce: p.nonce, nowS: o.nowS(), useJti: (j, exp) => o.store.useJti(j, exp, o.nowS()) });
      let r = check(held());
      // An unknown kid: one refetch of the list (at most once in the refresh window), then once more.
      if (!r.ok && r.reason === "unknown_kid") { await api.refreshKeys(); r = check(held()); }
      return r.ok && typeof idToken === "string" && idToken.length <= 8192 ? { ok: true, value: { ...r.value, idToken } } : r;
    },
  };
  return api;
}
