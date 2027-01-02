/**
 * D2038 S1: the shared Orcie Google Chat app, cloud side (docs/design/d2038-google-chat-shared-app.md).
 *
 * - `/hooks/google-chat`: Google's signed event (RS256 JWT by chat@system.gserviceaccount.com, `aud` = our project number), routed
 *   by space to the one Orcie paired with it, as a cloud-signed push through the relay. The answer to Google is synchronous and
 *   never waits on the Orcie beyond the relay's 5 s.
 *   Q182 [automapal-orcie-be-3]: the same route also takes a Google Workspace add-on Chat event (a Chat app built as an add-on):
 *   a Google ID token for the add-ons service agent of our project with `aud` = this endpoint's URL, and a body
 *   `{commonEventObject, chat: {user, space, eventTime, <one payload>}}`. It is turned into the classic event shape before
 *   routing and the push, so the instance sees one format; a synchronous answer is wrapped in
 *   `hostAppDataAction.chatDataAction.createMessageAction`. Docs: developers.google.com/workspace/chat/verify-requests-from-chat,
 *   developers.google.com/workspace/add-ons/concepts/event-objects, developers.google.com/workspace/add-ons/chat/build.
 * - `/api/v1/chat/codes`, `/spaces`, `/spaces/delete`, `/call`: the instance's signed calls (register a pairing code hash, bind and
 *   unbind a space, make an allow-listed Chat API call through the shared service account).
 *
 * The cloud stores no bodies: the space map, code hashes, pending pairings, attachment names from the last hour, rate counters
 * and a metadata audit (30 days). A body is held in memory only for the one push or the one call.
 */
import { createHash, createPrivateKey, createPublicKey, randomBytes, sign, verify, type KeyObject } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { ed25519FromRaw, type Registry } from "./registry.js";
import type { KeyStore } from "./keystore.js";

export const CHAT_ISSUER = "chat@system.gserviceaccount.com";
export const CHAT_CERTS_URL = "https://www.googleapis.com/service_accounts/v1/jwk/chat@system.gserviceaccount.com";
/** Q182: a Google ID token (add-on events) has either form of Google's issuer; its keys are Google's OAuth2 certificates. */
export const ADDON_ISSUERS: readonly string[] = Object.freeze(["https://accounts.google.com", "accounts.google.com"]);
export const GOOGLE_ID_CERTS_URL = "https://www.googleapis.com/oauth2/v3/certs";
/** The add-ons service agent Google signs an add-on event's token as, for a project number. */
export const addonEmail = (project: string): string => `service-${project}@gcp-sa-gsuiteaddons.iam.gserviceaccount.com`;
export const CHAT_API = "https://chat.googleapis.com";
export const SIGN_CHAT_CODE = "orcie-c1-chat-code\n";
export const SIGN_CHAT_BIND = "orcie-c1-chat-bind\n";
export const SIGN_CHAT_UNBIND = "orcie-c1-chat-unbind\n";
export const SIGN_CHAT_CALL = "orcie-c1-chat-call\n";
/** The cloud's signature over a push to the relay's loopback listener (header `orcie-cloud-signature`). */
export const SIGN_PUSH = "orcie-c1-push\n";
export const CHAT_PUSH_TYP = "orcie-chat-push+jwt";
export const PROVIDER = "google";

export const TEXT = {
  unpaired: "Send `@Orcie` followed by the pairing code from your Orcie's Chat settings.",
  offline: "This Orcie is offline right now; this message wasn't delivered. Try again when it's back.",
  timeout: "This Orcie didn't answer in time; your message may not have been delivered.",
  alreadyPaired: "This space is already paired with an Orcie. Remove it there first.",
  tooManySpaces: "This Orcie has too many spaces paired",
  badCode: "That code isn't valid or has expired.",
  paired: "Paired with Orcie.",
  pairFailed: "Pairing failed; ask the owner for a new code.",
  tooManyTries: "Too many tries; wait an hour.",
  slowDown: "Slow down, this space is sending too fast",
} as const;

export const LIMITS = {
  hookPerMinute: 600, spacePerMinute: 30, instancePushPerMinute: 120, callPerMinute: 60, mediaBytesPerDay: 50 * 1024 * 1024,
  triesPerSpacePerHour: 5, triesPerSenderPerDay: 20, spacesPerInstance: 50, spacesTotal: 20_000, liveCodesPerInstance: 5,
  /** §7 cloud → Google: one token bucket for every Chat API call the shared service account makes (all instances), refilled at this rate… */
  googlePerMinute: 2400,
  /** …and holding at most this many, so a quiet minute can't save up a burst past Google's per-project quota. */
  googleBurst: 100,
};
export type ChatLimits = Readonly<Record<keyof typeof LIMITS, number>>;
Object.freeze(LIMITS);

const SKEW_S = 30;
const NONCE_KEEP_S = 2 * SKEW_S + 60;
const CODE_TTL_S = 600;
const PENDING_S = 600;
const MEDIA_KEEP_S = 3600;
const AUDIT_KEEP_S = 30 * 24 * 3600;
const PUSH_TTL_S = 60;
const CERTS_MAX_S = 24 * 3600;
const CALL_BODY_MAX = 1024 * 1024;
const MEDIA_MAX = 10 * 1024 * 1024;
const B64U = /^[A-Za-z0-9_-]+$/;
const NONCE = /^[A-Za-z0-9_-]{16,128}$/;
const INSTANCE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const SPACE = /^spaces\/[A-Za-z0-9_-]{1,128}$/;
const REF = /^[A-Za-z0-9_-]{1,128}$/;
const HASH = /^[0-9a-f]{64}$/;
/** What a person types: `orcie-` and 8 Crockford characters (either case). */
const CODE = /^orcie-([0-9A-HJKMNP-TV-Z]{8})$/i;
/** A Google attachment resource name, as the cloud will put it in a `media/` path. */
const RESOURCE = /^[A-Za-z0-9_.=+\/-]{1,512}$/;
const SEGMENT = "[A-Za-z0-9_~-][A-Za-z0-9_.~-]{0,255}";

export interface ChatReply { readonly status: number; readonly body?: Record<string, unknown> }
const reply = (status: number, body?: Record<string, unknown>): ChatReply => (body ? { status, body } : { status });
const text = (t: string): ChatReply => reply(200, { text: t });
const NOT_FOUND = reply(404, { error: "not_found" });
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const sha256hex = (b: Buffer | string): string => createHash("sha256").update(b).digest("hex");
const enc = (v: unknown): string => Buffer.from(JSON.stringify(v)).toString("base64url");

/** What the relay said about one push (PR 2 carries it to the instance as PUSH / PUSH_ACK / PUSH_DONE). */
export type PushResult = "delivered" | "offline" | "timeout" | "cap_reached" | { code: string };
export type Pusher = (p: { name: string; envelope: string; body: Buffer }) => Promise<PushResult>;

/**
 * The relay's loopback push listener: `POST {name, envelope, body (base64url)}` signed by the cloud's push key over
 * `orcie-c1-push\n` + body. `404 no_tunnel` (or no connection at all) is offline; `200 {result}` carries the relay's decision.
 * A request that doesn't come back in time may have been delivered, so it is a timeout, never offline.
 */
export function relayPusher(o: { url: string; key: KeyObject; doFetch?: typeof fetch }): Pusher {
  const doFetch = o.doFetch ?? fetch;
  return async ({ name, envelope, body }) => {
    const raw = Buffer.from(JSON.stringify({ name, envelope, body: body.toString("base64url") }));
    let r: Response;
    try {
      r = await doFetch(o.url, { method: "POST", redirect: "manual", signal: AbortSignal.timeout(8_000), headers: { "content-type": "application/json", "orcie-cloud-signature": sign(null, Buffer.concat([Buffer.from(SIGN_PUSH), raw]), o.key).toString("base64url") }, body: raw });
    } catch (e) {
      return (e as Error).name === "TimeoutError" ? "timeout" : "offline";
    }
    let v: unknown;
    try { v = await r.json(); } catch { v = undefined; }
    if (r.status !== 200 || !isObj(v)) return "offline"; // 404 no_tunnel, or a relay that said nothing usable
    const res = v["result"];
    if (res === "delivered" || res === "timeout" || res === "cap_reached" || res === "offline") return res;
    if (res === "refused" && typeof v["code"] === "string" && /^[a-z_]{1,32}$/.test(v["code"])) return { code: v["code"] };
    return "offline";
  };
}

/** A token bucket on the clock: `take()` spends one token if there is one; tokens come back at `perMinute`, up to `burst`. */
export function tokenBucket(nowMs: () => number, perMinute: number, burst: number): { take(): boolean } {
  let tokens = burst, at = nowMs();
  return {
    take() {
      const now = nowMs();
      if (now > at) { tokens = Math.min(burst, tokens + ((now - at) * perMinute) / 60_000); at = now; }
      if (tokens < 1) return false;
      tokens -= 1;
      return true;
    },
  };
}

/** Fixed one-minute windows per key, dropped when they end. */
function windows(nowMs: () => number): (key: string, perMinute: number) => boolean {
  const hits = new Map<string, { start: number; n: number }>();
  return (key, perMinute) => {
    const now = nowMs();
    if (hits.size > 50_000) for (const [k, v] of hits) if (now - v.start >= 60_000) hits.delete(k);
    const h = hits.get(key);
    if (!h || now - h.start >= 60_000) { hits.set(key, { start: now, n: 1 }); return 1 <= perMinute; }
    return ++h.n <= perMinute;
  };
}

export interface ChatGoogleOptions {
  readonly dbPath: string;
  readonly registry: Registry;
  /** The C0 signing keys the instance trusts through the root-signed list; the envelope is signed with the current one. */
  readonly store: Pick<KeyStore, "signingKey">;
  /** The instance's relay name (the push is addressed to its tunnel). */
  readonly names?: { activeName(instanceId: string): string | undefined };
  /** automapal's Chat project number: the `aud` Google signs for. */
  readonly project: string;
  /** The envelope's `iss` (the cloud's public origin). */
  readonly issuer: string;
  /** Q182: this route's public URL, the `aud` of an add-on event's token. Default `${issuer}/hooks/google-chat`. */
  readonly endpoint?: string;
  readonly pusher: Pusher;
  /** An access token for the shared service account (scope chat.bot), or undefined when none can be had now. */
  readonly token: () => Promise<string | undefined>;
  /** Google's certificates and the Chat API. Only replaced in tests. */
  readonly doFetch?: typeof fetch;
  readonly nowMs?: () => number;
  readonly limits?: Partial<ChatLimits>;
  readonly log?: (line: string) => void;
}

type Signed = { body: Record<string, unknown>; instanceId: string };
type Certs = { keys: Map<string, KeyObject>; until: number; fetched: number };
/** Which of Google's two formats a request came in (Q182). */
type Format = "classic" | "addon";
/** Q182: the add-on payload field → the classic event type it stands for (event-objects doc, "Chat event object"). */
const ADDON_TYPES: ReadonlyArray<readonly [string, string]> = [
  ["messagePayload", "MESSAGE"], ["addedToSpacePayload", "ADDED_TO_SPACE"], ["removedFromSpacePayload", "REMOVED_FROM_SPACE"],
  ["appCommandPayload", "APP_COMMAND"], ["buttonClickedPayload", "CARD_CLICKED"], ["widgetUpdatedPayload", "WIDGET_UPDATED"],
];
/** The payload fields carried over into the classic shape as they are. */
const ADDON_KEEP = ["message", "thread", "appCommandMetadata", "configCompleteRedirectUri", "isDialogEvent", "dialogEventType", "interactionAdd"] as const;

/**
 * Q182 [automapal-orcie-be-3]: an add-on Chat event in the classic shape: `type` from the one payload present (none, or one we
 * don't know, is `UNKNOWN`), `space` from the payload or else `chat.space`, `user` and `eventTime` from `chat`, the payload's
 * message/thread/command fields, and `commonEventObject` as `common`. Undefined when the body isn't an add-on Chat event.
 */
function fromAddon(ev: Record<string, unknown>): Record<string, unknown> | undefined {
  const chat = ev["chat"];
  if (!isObj(chat)) return undefined;
  const found = ADDON_TYPES.find(([f]) => isObj(chat[f]));
  const payload = found ? (chat[found[0]] as Record<string, unknown>) : {};
  const out: Record<string, unknown> = { type: found ? found[1] : "UNKNOWN", format: "addon" };
  const space = isObj(payload["space"]) ? payload["space"] : chat["space"];
  if (space !== undefined) out["space"] = space;
  if (chat["user"] !== undefined) out["user"] = chat["user"];
  if (chat["eventTime"] !== undefined) out["eventTime"] = chat["eventTime"];
  for (const k of ADDON_KEEP) if (payload[k] !== undefined) out[k] = payload[k];
  if (isObj(ev["commonEventObject"])) out["common"] = ev["commonEventObject"];
  return out;
}

/** Q182: an answer to an add-on event: a message goes in createMessageAction; an empty `{}` (or no body) stays as it is. */
function asAddon(r: ChatReply): ChatReply {
  if (r.status !== 200 || !r.body || Object.keys(r.body).length === 0) return r;
  return reply(200, { hostAppDataAction: { chatDataAction: { createMessageAction: { message: r.body } } } });
}

export class ChatGoogle {
  private readonly db: DatabaseSync;
  private readonly nowMs: () => number;
  private readonly doFetch: typeof fetch;
  private readonly lim: ChatLimits;
  private readonly hit: (key: string, perMinute: number) => boolean;
  /** §7: shared by every call to the Chat API through the service account, whichever instance asked. */
  private readonly bucket: { take(): boolean };
  /** Per certificate URL (the classic Chat issuer's, and Google's ID-token keys for add-on events). */
  private readonly certs = new Map<string, Certs>();
  private readonly certsInFlight = new Map<string, Promise<void>>();
  private readonly endpoint: string;

  constructor(private readonly o: ChatGoogleOptions) {
    this.nowMs = o.nowMs ?? Date.now;
    this.endpoint = o.endpoint ?? `${o.issuer}/hooks/google-chat`;
    this.doFetch = o.doFetch ?? fetch;
    this.lim = { ...LIMITS, ...o.limits };
    this.hit = windows(this.nowMs);
    this.bucket = tokenBucket(this.nowMs, this.lim.googlePerMinute, this.lim.googleBurst);
    this.db = new DatabaseSync(o.dbPath);
    this.db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS chat_spaces (provider TEXT NOT NULL, space TEXT NOT NULL, instance_id TEXT NOT NULL, binding_ref TEXT NOT NULL, paired_at INTEGER NOT NULL, last_event_at INTEGER NOT NULL, PRIMARY KEY (provider, space));
      CREATE INDEX IF NOT EXISTS chat_spaces_instance ON chat_spaces (instance_id);
      CREATE TABLE IF NOT EXISTS chat_codes (code_hash TEXT PRIMARY KEY, instance_id TEXT NOT NULL, provider TEXT NOT NULL, exp INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS chat_pending (provider TEXT NOT NULL, space TEXT NOT NULL, instance_id TEXT NOT NULL, until INTEGER NOT NULL, PRIMARY KEY (provider, space, instance_id));
      CREATE TABLE IF NOT EXISTS chat_tries (key TEXT NOT NULL, t INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS chat_media (provider TEXT NOT NULL, space TEXT NOT NULL, resource TEXT NOT NULL, t INTEGER NOT NULL, PRIMARY KEY (provider, space, resource));
      CREATE TABLE IF NOT EXISTS chat_nonces (instance_id TEXT NOT NULL, nonce TEXT NOT NULL, t INTEGER NOT NULL, PRIMARY KEY (instance_id, nonce));
      CREATE TABLE IF NOT EXISTS chat_audit (id INTEGER PRIMARY KEY AUTOINCREMENT, t INTEGER NOT NULL, provider TEXT NOT NULL, space TEXT NOT NULL, instance_id TEXT NOT NULL, kind TEXT NOT NULL, result TEXT NOT NULL, bytes INTEGER NOT NULL);
    `);
  }

  private closed = false;
  close(): void { if (!this.closed) { this.closed = true; this.db.close(); } }
  private nowS(): number { return Math.floor(this.nowMs() / 1000); }

  private audit(space: string, instanceId: string, kind: string, result: string, bytes: number): void {
    const now = this.nowS();
    this.db.prepare("DELETE FROM chat_audit WHERE t < ?").run(now - AUDIT_KEEP_S);
    this.db.prepare("INSERT INTO chat_audit (t, provider, space, instance_id, kind, result, bytes) VALUES (?, ?, ?, ?, ?, ?, ?)").run(now, PROVIDER, space, instanceId, kind, result, bytes);
  }

  /** The instance was removed (Disconnect, unlink) or revoked: its spaces, codes and pending pairings go with it. */
  instanceGone(instanceId: string): void {
    for (const t of ["chat_spaces", "chat_codes", "chat_pending", "chat_nonces"]) this.db.prepare(`DELETE FROM ${t} WHERE instance_id = ?`).run(instanceId);
  }

  /** Spaces paired with an instance (tests and the account page). */
  spacesOf(instanceId: string): Array<{ space: string; binding_ref: string }> {
    return this.db.prepare("SELECT space, binding_ref FROM chat_spaces WHERE instance_id = ? ORDER BY space").all(instanceId) as Array<{ space: string; binding_ref: string }>;
  }

  // ---- Google's token ----

  private cache(url: string): Certs {
    let c = this.certs.get(url);
    if (!c) { c = { keys: new Map(), until: 0, fetched: -Infinity }; this.certs.set(url, c); }
    return c;
  }

  private async loadCerts(url: string): Promise<void> {
    const running = this.certsInFlight.get(url);
    if (running) return running;
    const p = (async () => {
      const c = this.cache(url);
      c.fetched = this.nowMs();
      try {
        const r = await this.doFetch(url, { redirect: "manual", signal: AbortSignal.timeout(10_000) });
        if (r.status !== 200) return;
        const v = (await r.json()) as unknown;
        if (!isObj(v) || !Array.isArray(v["keys"])) return;
        const keys = new Map<string, KeyObject>();
        for (const k of v["keys"]) {
          if (!isObj(k) || k["kty"] !== "RSA" || typeof k["kid"] !== "string" || typeof k["n"] !== "string" || typeof k["e"] !== "string") continue;
          try { keys.set(k["kid"], createPublicKey({ key: { kty: "RSA", n: k["n"], e: k["e"] } as never, format: "jwk" })); } catch { /* skip a bad key */ }
        }
        const age = /max-age=(\d+)/.exec(r.headers.get("cache-control") ?? "");
        const maxAge = Math.min(age ? Number(age[1]) : 3600, CERTS_MAX_S);
        this.certs.set(url, { keys, until: this.nowMs() + maxAge * 1000, fetched: c.fetched });
      } catch { /* keep what we have; the next request tries again after the minute */ }
    })().finally(() => { this.certsInFlight.delete(url); });
    this.certsInFlight.set(url, p);
    return p;
  }

  private async key(url: string, kid: string): Promise<KeyObject | undefined> {
    const now = this.nowMs();
    const running = this.certsInFlight.get(url);
    if (running) await running;
    else {
      const c = this.cache(url);
      if ((now >= c.until || !c.keys.has(kid)) && now - c.fetched >= 60_000) await this.loadCerts(url);
    }
    const c = this.cache(url);
    return this.nowMs() < c.until ? c.keys.get(kid) : undefined;
  }

  /**
   * Google's bearer token: RS256 only, ±30 s, and one of
   * - classic: `iss` chat@system.gserviceaccount.com, `aud` our project number, keys from that issuer's certificates;
   * - add-on (Q182): `iss` Google's accounts issuer, `email` our project's add-ons service agent with `email_verified`, `aud`
   *   this endpoint's URL, keys from Google's ID-token certificates (verify-requests-from-chat doc, "add-on" tab).
   */
  private async googleSigned(auth: unknown): Promise<Format | undefined> {
    if (typeof auth !== "string") return undefined;
    const m = /^Bearer ([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(auth);
    if (!m) return undefined;
    let h: unknown, c: unknown;
    try { h = JSON.parse(Buffer.from(m[1]!, "base64url").toString("utf8")); c = JSON.parse(Buffer.from(m[2]!, "base64url").toString("utf8")); } catch { return undefined; }
    if (!isObj(h) || h["alg"] !== "RS256" || typeof h["kid"] !== "string" || !isObj(c)) return undefined;
    const now = this.nowS();
    const exp = c["exp"], iat = c["iat"];
    let format: Format, url: string;
    if (c["iss"] === CHAT_ISSUER && c["aud"] === this.o.project) { format = "classic"; url = CHAT_CERTS_URL; }
    else if (typeof c["iss"] === "string" && ADDON_ISSUERS.includes(c["iss"]) && c["email"] === addonEmail(this.o.project) && c["email_verified"] === true && c["aud"] === this.endpoint) { format = "addon"; url = GOOGLE_ID_CERTS_URL; }
    else return undefined;
    if (typeof exp !== "number" || typeof iat !== "number" || now > exp + SKEW_S || iat > now + SKEW_S) return undefined;
    const key = await this.key(url, h["kid"]);
    if (!key) return undefined;
    try { return verify("RSA-SHA256", Buffer.from(`${m[1]}.${m[2]}`), key, Buffer.from(m[3]!, "base64url")) ? format : undefined; } catch { return undefined; }
  }

  // ---- the push ----

  private async push(instanceId: string, kind: "event" | "pair", space: string, bindingRef: string | undefined, body: Buffer): Promise<PushResult> {
    if (!this.o.registry.instance(instanceId)) return "offline";
    const name = this.o.names?.activeName(instanceId);
    const now = this.nowS();
    const key = this.o.store.signingKey(now, PUSH_TTL_S);
    if (!name || !key) return "offline";
    const claims: Record<string, unknown> = { iss: this.o.issuer, aud: instanceId, jti: randomBytes(16).toString("base64url"), iat: now, exp: Math.min(now + PUSH_TTL_S, key.exp), kind, provider: PROVIDER, space, ...(bindingRef ? { binding_ref: bindingRef } : {}), body_sha256: sha256hex(body) };
    const head = `${enc({ alg: "EdDSA", typ: CHAT_PUSH_TYP, kid: key.kid })}.${enc(claims)}`;
    const envelope = `${head}.${sign(null, Buffer.from(head), key.key).toString("base64url")}`;
    try { return await this.o.pusher({ name, envelope, body }); } catch { return "offline"; }
  }

  private answer(r: PushResult, space: string, instanceId: string, kind: string, bytes: number): ChatReply {
    if (r === "delivered") { this.audit(space, instanceId, kind, "forwarded", bytes); return reply(200, {}); }
    if (r === "timeout") { this.audit(space, instanceId, kind, "timeout", bytes); return text(TEXT.timeout); }
    this.audit(space, instanceId, kind, r === "cap_reached" ? "cap_reached" : typeof r === "object" && r.code === "no_binding" ? "no_binding" : "offline", bytes);
    return text(TEXT.offline);
  }

  // ---- /hooks/google-chat ----

  /** The event, after the server's per-address limit and 1 MB cap. An empty body is sent as no body at all. */
  async hook(raw: Buffer, auth: unknown): Promise<ChatReply> {
    const format = await this.googleSigned(auth);
    if (!format) return reply(401);
    if (!this.hit("hook", this.lim.hookPerMinute)) return reply(429);
    let ev: unknown;
    try { ev = JSON.parse(raw.toString("utf8")); } catch { return reply(400); }
    if (!isObj(ev)) return reply(400);
    // Q182: the body must be in the token's format; an add-on event is turned into the classic shape and pushed as that.
    if (format === "classic") return this.route(ev["chat"] === undefined ? ev : undefined, raw);
    const classic = fromAddon(ev);
    return asAddon(await this.route(classic, classic ? Buffer.from(JSON.stringify(classic)) : raw));
  }

  /** A classic-shape event (undefined: a body in the other format) and the bytes that are pushed for it. */
  private async route(ev: Record<string, unknown> | undefined, raw: Buffer): Promise<ChatReply> {
    if (!ev || !isObj(ev["space"]) || typeof ev["space"]["name"] !== "string" || !SPACE.test(ev["space"]["name"])) return reply(400);
    const space = ev["space"]["name"];
    const type = typeof ev["type"] === "string" ? ev["type"] : "";
    const kind = /^[A-Z_]{1,32}$/.test(type) ? type.toLowerCase() : "unknown";
    const msg = isObj(ev["message"]) ? ev["message"] : undefined;
    const row = this.db.prepare("SELECT instance_id, binding_ref FROM chat_spaces WHERE provider = ? AND space = ?").get(PROVIDER, space) as { instance_id: string; binding_ref: string } | undefined;

    if (type === "REMOVED_FROM_SPACE") {
      if (!row) return reply(200, {});
      this.db.prepare("DELETE FROM chat_spaces WHERE provider = ? AND space = ?").run(PROVIDER, space);
      const r = await this.push(row.instance_id, "event", space, row.binding_ref, raw);
      this.audit(space, row.instance_id, kind, r === "delivered" ? "forwarded" : typeof r === "string" ? r : "offline", raw.length);
      return reply(200, {});
    }
    if (!this.hit(`space:${space}`, this.lim.spacePerMinute)) { this.audit(space, row?.instance_id ?? "", kind, "rate_limited", raw.length); return text(TEXT.slowDown); }

    const arg = typeof msg?.["argumentText"] === "string" ? msg["argumentText"].trim() : "";
    const looksLikeCode = /^orcie-/i.test(arg);
    if (!row) {
      if (type === "MESSAGE" && looksLikeCode) return this.useCode(ev, space, arg, msg);
      this.audit(space, "", kind, "unpaired", raw.length);
      return text(TEXT.unpaired);
    }
    if (type === "MESSAGE" && CODE.test(arg)) return text(TEXT.alreadyPaired);
    if (!this.hit(`instance:${row.instance_id}`, this.lim.instancePushPerMinute)) { this.audit(space, row.instance_id, kind, "rate_limited", raw.length); return text(TEXT.slowDown); }
    const now = this.nowS();
    this.db.prepare("UPDATE chat_spaces SET last_event_at = ? WHERE provider = ? AND space = ?").run(now, PROVIDER, space);
    const atts = Array.isArray(msg?.["attachment"]) ? msg["attachment"] : [];
    this.db.prepare("DELETE FROM chat_media WHERE t < ?").run(now - MEDIA_KEEP_S);
    for (const a of atts.slice(0, 20)) {
      const rn = isObj(a) && isObj(a["attachmentDataRef"]) ? a["attachmentDataRef"]["resourceName"] : undefined;
      if (typeof rn === "string" && RESOURCE.test(rn) && !rn.includes("..")) this.db.prepare("INSERT OR REPLACE INTO chat_media (provider, space, resource, t) VALUES (?, ?, ?, ?)").run(PROVIDER, space, rn, now);
    }
    return this.answer(await this.push(row.instance_id, "event", space, row.binding_ref, raw), space, row.instance_id, kind, raw.length);
  }

  private async useCode(ev: Record<string, unknown>, space: string, arg: string, msg: Record<string, unknown> | undefined): Promise<ChatReply> {
    const now = this.nowS();
    const sender = isObj(msg?.["sender"]) && typeof msg["sender"]["name"] === "string" ? msg["sender"]["name"].slice(0, 128) : isObj(ev["user"]) && typeof ev["user"]["name"] === "string" ? ev["user"]["name"].slice(0, 128) : "unknown";
    this.db.prepare("DELETE FROM chat_tries WHERE t < ?").run(now - 24 * 3600);
    const count = (key: string, since: number): number => (this.db.prepare("SELECT COUNT(*) AS n FROM chat_tries WHERE key = ? AND t > ?").get(key, since) as { n: number }).n;
    if (count(`space:${space}`, now - 3600) >= this.lim.triesPerSpacePerHour || count(`sender:${sender}`, now - 24 * 3600) >= this.lim.triesPerSenderPerDay) {
      this.audit(space, "", "pair", "rate_limited", 0);
      return text(TEXT.tooManyTries);
    }
    const m = CODE.exec(arg);
    const code = m ? `orcie-${m[1]!.toUpperCase()}` : undefined;
    const hit = code ? this.db.prepare("SELECT instance_id FROM chat_codes WHERE code_hash = ? AND provider = ? AND used = 0 AND exp > ?").get(sha256hex(code), PROVIDER, now) as { instance_id: string } | undefined : undefined;
    if (!code || !hit || !this.o.registry.instance(hit.instance_id)) {
      const ins = this.db.prepare("INSERT INTO chat_tries (key, t) VALUES (?, ?)");
      ins.run(`space:${space}`, now); ins.run(`sender:${sender}`, now);
      this.audit(space, "", "pair", "pair_failed", 0);
      return text(TEXT.badCode);
    }
    if (this.overCap(hit.instance_id)) { this.audit(space, hit.instance_id, "pair", "rate_limited", 0); return text(TEXT.tooManySpaces); }
    this.db.prepare("UPDATE chat_codes SET used = 1 WHERE code_hash = ?").run(sha256hex(code));
    this.db.prepare("DELETE FROM chat_pending WHERE until <= ?").run(now);
    this.db.prepare("INSERT OR REPLACE INTO chat_pending (provider, space, instance_id, until) VALUES (?, ?, ?, ?)").run(PROVIDER, space, hit.instance_id, now + PENDING_S);
    const sp = ev["space"] as Record<string, unknown>;
    const body = Buffer.from(JSON.stringify({ code, space, display_name: typeof sp["displayName"] === "string" ? sp["displayName"] : "", event: ev }));
    const r = await this.push(hit.instance_id, "pair", space, undefined, body);
    if (typeof r === "object") { this.audit(space, hit.instance_id, "pair", "pair_failed", body.length); return text(TEXT.pairFailed); }
    return this.answer(r, space, hit.instance_id, "pair", body.length);
  }

  private overCap(instanceId: string): boolean {
    const mine = (this.db.prepare("SELECT COUNT(*) AS n FROM chat_spaces WHERE instance_id = ?").get(instanceId) as { n: number }).n;
    const all = (this.db.prepare("SELECT COUNT(*) AS n FROM chat_spaces").get() as { n: number }).n;
    return mine >= this.lim.spacesPerInstance || all >= this.lim.spacesTotal;
  }

  // ---- the instance's signed calls ----

  private signed(raw: Buffer, sigHeader: unknown, domain: string): Signed | undefined {
    if (typeof sigHeader !== "string" || !B64U.test(sigHeader)) return undefined;
    let body: unknown;
    try { body = JSON.parse(raw.toString("utf8")); } catch { return undefined; }
    if (!isObj(body) || typeof body["instance_id"] !== "string" || !INSTANCE_ID.test(body["instance_id"])) return undefined;
    const inst = this.o.registry.instanceAny(body["instance_id"]);
    const pub = inst ? ed25519FromRaw(inst.publicKey) : undefined;
    const sig = Buffer.from(sigHeader, "base64url");
    if (!inst || inst.revoked || !pub || sig.length !== 64 || !verify(null, Buffer.concat([Buffer.from(domain), raw]), pub, sig)) return undefined;
    if (body["provider"] !== PROVIDER) return undefined;
    return { body, instanceId: body["instance_id"] };
  }

  private fresh(instanceId: string, body: Record<string, unknown>): "ok" | "request_expired" | "refused" {
    const now = this.nowS();
    const iat = body["iat"], nonce = body["nonce"];
    if (typeof iat !== "number" || !Number.isSafeInteger(iat) || Math.abs(now - iat) > SKEW_S) return "request_expired";
    if (typeof nonce !== "string" || !NONCE.test(nonce)) return "refused";
    this.db.prepare("DELETE FROM chat_nonces WHERE t < ?").run(now - NONCE_KEEP_S);
    try { this.db.prepare("INSERT INTO chat_nonces (instance_id, nonce, t) VALUES (?, ?, ?)").run(instanceId, nonce, now); } catch { return "refused"; }
    return "ok";
  }

  private open(raw: Buffer, sig: unknown, domain: string): Signed | ChatReply {
    const s = this.signed(raw, sig, domain);
    if (!s) return NOT_FOUND;
    const f = this.fresh(s.instanceId, s.body);
    return f === "ok" ? s : reply(f === "request_expired" ? 401 : 409, { error: f });
  }

  /** `POST /api/v1/chat/codes`: a pairing code's hash, live for at most 10 minutes. */
  registerCode(raw: Buffer, sig: unknown): ChatReply {
    const s = this.open(raw, sig, SIGN_CHAT_CODE);
    if (!("instanceId" in s)) return s;
    const now = this.nowS();
    const h = s.body["code_hash"], exp = s.body["exp"];
    if (typeof h !== "string" || !HASH.test(h) || typeof exp !== "number" || !Number.isSafeInteger(exp) || exp <= now || exp > now + CODE_TTL_S + SKEW_S) return reply(400, { error: "malformed" });
    this.db.prepare("DELETE FROM chat_codes WHERE exp <= ?").run(now);
    const live = (this.db.prepare("SELECT COUNT(*) AS n FROM chat_codes WHERE instance_id = ? AND used = 0").get(s.instanceId) as { n: number }).n;
    if (live >= this.lim.liveCodesPerInstance) return reply(429, { error: "too_many_codes" });
    try { this.db.prepare("INSERT INTO chat_codes (code_hash, instance_id, provider, exp) VALUES (?, ?, ?, ?)").run(h, s.instanceId, PROVIDER, exp); } catch { return reply(409, { error: "duplicate" }); }
    return reply(200, { ok: true });
  }

  /** `POST /api/v1/chat/spaces`: core paired the space; only now is the map row written. */
  async bind(raw: Buffer, sig: unknown): Promise<ChatReply> {
    const s = this.open(raw, sig, SIGN_CHAT_BIND);
    if (!("instanceId" in s)) return s;
    const now = this.nowS();
    const space = s.body["space"], ref = s.body["binding_ref"];
    if (typeof space !== "string" || !SPACE.test(space) || typeof ref !== "string" || !REF.test(ref)) return reply(400, { error: "malformed" });
    const pending = this.db.prepare("SELECT 1 FROM chat_pending WHERE provider = ? AND space = ? AND instance_id = ? AND until > ?").get(PROVIDER, space, s.instanceId, now);
    if (!pending) return NOT_FOUND;
    const held = this.db.prepare("SELECT instance_id FROM chat_spaces WHERE provider = ? AND space = ?").get(PROVIDER, space) as { instance_id: string } | undefined;
    if (held && held.instance_id !== s.instanceId) return reply(409, { error: "space_taken" });
    if (!held && this.overCap(s.instanceId)) return reply(429, { error: "too_many_spaces" });
    this.db.prepare("INSERT OR REPLACE INTO chat_spaces (provider, space, instance_id, binding_ref, paired_at, last_event_at) VALUES (?, ?, ?, ?, ?, ?)").run(PROVIDER, space, s.instanceId, ref, now, now);
    this.db.prepare("DELETE FROM chat_pending WHERE provider = ? AND space = ?").run(PROVIDER, space);
    this.audit(space, s.instanceId, "bind", "paired", 0);
    void this.google("POST", `/v1/${space}/messages`, JSON.stringify({ text: TEXT.paired }), "application/json").catch(() => undefined);
    return reply(200, { ok: true });
  }

  /** `POST /api/v1/chat/spaces/delete`: the instance unpaired the space. */
  unbind(raw: Buffer, sig: unknown): ChatReply {
    const s = this.open(raw, sig, SIGN_CHAT_UNBIND);
    if (!("instanceId" in s)) return s;
    const space = s.body["space"];
    if (typeof space !== "string" || !SPACE.test(space)) return reply(400, { error: "malformed" });
    const r = this.db.prepare("DELETE FROM chat_spaces WHERE provider = ? AND space = ? AND instance_id = ?").run(PROVIDER, space, s.instanceId);
    if (Number(r.changes) === 0) return NOT_FOUND;
    this.audit(space, s.instanceId, "unbind", "deleted", 0);
    return reply(200, { deleted: true });
  }

  private async google(method: string, path: string, body: Buffer | string | undefined, type: string | undefined, max = CALL_BODY_MAX): Promise<{ status: number; content_type: string; body: Buffer } | "rate_limited" | "no_token" | "upstream" | "too_large"> {
    if (!this.bucket.take()) return "rate_limited";
    const tok = await this.o.token();
    if (!tok) return "no_token";
    let r: Response;
    try {
      r = await this.doFetch(`${CHAT_API}${path}`, { method, redirect: "manual", signal: AbortSignal.timeout(10_000), headers: { authorization: `Bearer ${tok}`, ...(type ? { "content-type": type } : {}) }, ...(body !== undefined ? { body: typeof body === "string" ? body : new Uint8Array(body) } : {}) });
    } catch { return "upstream"; }
    const len = Number(r.headers.get("content-length") ?? "0");
    if (len > max) { void r.body?.cancel().catch(() => undefined); return "too_large"; }
    let buf: Buffer;
    try { buf = Buffer.from(await r.arrayBuffer()); } catch { return "upstream"; }
    if (buf.length > max) return "too_large";
    return { status: r.status, content_type: (r.headers.get("content-type") ?? "").slice(0, 200), body: buf };
  }

  /** `POST /api/v1/chat/call`: one allow-listed Chat API call for a paired space, through the shared service account. */
  async call(raw: Buffer, sig: unknown): Promise<ChatReply> {
    const s = this.open(raw, sig, SIGN_CHAT_CALL);
    if (!("instanceId" in s)) return s;
    const b = s.body;
    const space = b["space"], ref = b["binding_ref"], method = b["method"], path = b["path"], query = b["query"] ?? {}, media = b["media"];
    if (typeof space !== "string" || !SPACE.test(space) || typeof ref !== "string" || !REF.test(ref) || typeof method !== "string" || typeof path !== "string" || path.length > 700 || !isObj(query)) return reply(400, { error: "malformed" });
    const row = this.db.prepare("SELECT 1 FROM chat_spaces WHERE provider = ? AND space = ? AND instance_id = ? AND binding_ref = ?").get(PROVIDER, space, s.instanceId, ref);
    if (!row) return NOT_FOUND;
    const route = allowed(method, path, space);
    const now = this.nowS();
    if (!route || path.includes("..") || Object.entries(query).some(([k, v]) => !route.query.includes(k) || (typeof v !== "string" && typeof v !== "boolean") || String(v).length > 256)) return reply(403, { error: "path_not_allowed" });
    if (route.kind === "media") {
      const rn = path.slice("media/".length);
      const seen = this.db.prepare("SELECT 1 FROM chat_media WHERE provider = ? AND space = ? AND resource = ? AND t > ?").get(PROVIDER, space, rn, now - MEDIA_KEEP_S);
      if (!seen) return reply(403, { error: "path_not_allowed" });
    }
    if (route.kind === "upload" && (!isObj(media) || typeof media["content_type"] !== "string" || !/^[\w.+-]+\/[\w.+-]+$/.test(media["content_type"]) || typeof media["data"] !== "string" || !B64U.test(media["data"]))) return reply(400, { error: "malformed" });
    if (route.kind !== "upload" && media !== undefined) return reply(400, { error: "malformed" });
    if (!this.hit(`call:${s.instanceId}`, this.lim.callPerMinute)) return reply(429, { error: "rate_limited" });
    const isMedia = route.kind === "media" || route.kind === "upload";
    if (isMedia) {
      const used = (this.db.prepare("SELECT COALESCE(SUM(bytes), 0) AS n FROM chat_audit WHERE instance_id = ? AND kind = 'media' AND t > ?").get(s.instanceId, now - 24 * 3600) as { n: number }).n;
      if (used >= this.lim.mediaBytesPerDay) return reply(429, { error: "rate_limited" });
    }
    const qs = new URLSearchParams(Object.entries(query).map(([k, v]) => [k, String(v)]));
    let url = `/v1/${path}`, payload: Buffer | string | undefined, type: string | undefined;
    if (route.kind === "media") qs.set("alt", "media");
    if (route.kind === "upload") {
      const m = media as { content_type: string; data: string };
      const data = Buffer.from(m.data, "base64url");
      if (data.length > MEDIA_MAX) return reply(413, { error: "too_large" });
      const boundary = `orcie-${randomBytes(12).toString("hex")}`;
      const meta = JSON.stringify(isObj(b["body"]) ? b["body"] : {});
      payload = Buffer.concat([Buffer.from(`--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\ncontent-type: ${m.content_type}\r\n\r\n`), data, Buffer.from(`\r\n--${boundary}--`)]);
      type = `multipart/related; boundary=${boundary}`;
      url = `/upload/v1/${path}`;
      qs.set("uploadType", "multipart");
    } else if (b["body"] !== undefined && method !== "GET" && method !== "DELETE") {
      if (!isObj(b["body"])) return reply(400, { error: "malformed" });
      payload = JSON.stringify(b["body"]);
      type = "application/json";
    }
    const q = qs.toString();
    const r = await this.google(method, `${url}${q ? `?${q}` : ""}`, payload, type, route.kind === "media" ? MEDIA_MAX : CALL_BODY_MAX);
    const sent = payload === undefined ? 0 : Buffer.byteLength(payload);
    if (r === "rate_limited") { this.audit(space, s.instanceId, isMedia ? "media" : "call", "rate_limited", 0); return reply(429, { error: "rate_limited" }); }
    if (r === "no_token") { this.audit(space, s.instanceId, isMedia ? "media" : "call", "call:unavailable", 0); return reply(503, { error: "unavailable" }); }
    if (r === "upstream" || r === "too_large") { this.audit(space, s.instanceId, isMedia ? "media" : "call", `call:${r}`, sent); return reply(502, { error: r }); }
    this.audit(space, s.instanceId, isMedia ? "media" : "call", `call:${r.status}`, sent + r.body.length);
    return reply(200, { status: r.status, content_type: r.content_type, body: r.body.toString("base64url") });
  }
}

type Route = { kind: "message" | "attachment" | "upload" | "media"; query: readonly string[] };

/** The allow list, with the space pinned: anything not matched here is `403 path_not_allowed`. */
export function allowed(method: string, path: string, space: string): Route | undefined {
  const esc = space.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (method === "POST" && path === `${space}/messages`) return { kind: "message", query: ["threadKey", "messageReplyOption", "messageId", "requestId"] };
  if (new RegExp(`^${esc}/messages/${SEGMENT}$`).test(path)) {
    if (method === "PATCH" || method === "PUT") return { kind: "message", query: ["updateMask", "allowMissing"] };
    if (method === "DELETE") return { kind: "message", query: ["force"] };
  }
  if (method === "GET" && new RegExp(`^${esc}/messages/${SEGMENT}/attachments/${SEGMENT}$`).test(path)) return { kind: "attachment", query: [] };
  if (method === "POST" && path === `${space}/attachments:upload`) return { kind: "upload", query: [] };
  if (method === "GET" && path.startsWith("media/") && RESOURCE.test(path.slice(6))) return { kind: "media", query: [] };
  return undefined;
}

/**
 * The shared service account's access token (scope chat.bot), by the JWT-bearer grant. The key file's private key stays in memory;
 * the token is reused until a minute before it ends, and concurrent callers share one request. Undefined when Google won't give one.
 */
export function serviceAccountToken(o: { keyJson: string; doFetch?: typeof fetch; nowMs?: () => number }): () => Promise<string | undefined> {
  const doFetch = o.doFetch ?? fetch;
  const nowMs = o.nowMs ?? Date.now;
  const k = JSON.parse(o.keyJson) as unknown;
  if (!isObj(k) || typeof k["client_email"] !== "string" || typeof k["private_key"] !== "string") throw new Error("chat_sa_key_invalid");
  const email = k["client_email"];
  const key = createPrivateKey(k["private_key"]);
  let cached: { token: string; until: number } | undefined;
  let inFlight: Promise<string | undefined> | undefined;
  return () => {
    if (cached && nowMs() < cached.until) return Promise.resolve(cached.token);
    inFlight ??= (async () => {
      const now = Math.floor(nowMs() / 1000);
      const head = `${enc({ alg: "RS256", typ: "JWT" })}.${enc({ iss: email, scope: "https://www.googleapis.com/auth/chat.bot", aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600 })}`;
      const assertion = `${head}.${sign("RSA-SHA256", Buffer.from(head), key).toString("base64url")}`;
      try {
        const r = await doFetch("https://oauth2.googleapis.com/token", { method: "POST", redirect: "manual", signal: AbortSignal.timeout(10_000), headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }).toString() });
        if (r.status !== 200) return undefined;
        const v = (await r.json()) as unknown;
        if (!isObj(v) || typeof v["access_token"] !== "string" || typeof v["expires_in"] !== "number") return undefined;
        cached = { token: v["access_token"], until: nowMs() + Math.max(0, v["expires_in"] - 60) * 1000 };
        return cached.token;
      } catch { return undefined; }
    })().finally(() => { inFlight = undefined; });
    return inFlight;
  };
}
