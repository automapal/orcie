// Q102 #1444 gap 1b [automapal-orcie-be-4]: a web push NotificationChannel, written with node:crypto only (no new dependency).
//   - The payload is encrypted as RFC 8291 says (aes128gcm, RFC 8188), so the push service never reads the notice.
//   - Each request is signed with VAPID (RFC 8292, ES256).
//   - The VAPID key pair is made once and kept in the data folder (0600). The private half is never logged and never returned
//     by an API. Only the public half leaves the server (GET /api/me/push), because a browser needs it to subscribe.
//   - A push endpoint is a URL the browser gave, so each send is checked against the private-address guard (mcp-egress.ts)
//     and goes to exactly the address that was checked. A 404 or 410 from the push service means the subscription has
//     ended, and it is dropped.
//   - The channel is off until a member turns it on. It sends nothing to a member who has no subscription.
import { createCipheriv, createECDH, createPrivateKey, generateKeyPairSync, hkdfSync, randomBytes, sign, type KeyObject } from "node:crypto";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beginSetup } from "./sqlite-setup.js";
import { checkMcpAddress, type EgressTls, type Resolve } from "./mcp-egress.js";
import { pinnedRequest } from "./local-fetch.js";
import type { MemberNotification, NotificationChannel } from "../ports.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

export const WEB_PUSH_CHANNEL_ID = "web-push";
/** The most browsers one member can subscribe. Adding one past this drops their oldest subscription. */
export const PUSH_SUBS_PER_PERSON = 10;
/** The longest endpoint URL accepted. */
export const PUSH_ENDPOINT_MAX = 1024;
/** One aes128gcm record. The payload is a single record: plaintext + 1 delimiter byte + 16 tag bytes must fit in it. */
const RECORD_SIZE = 4096;
/** How long the push service keeps a notice for a browser that is offline. */
const TTL_SECONDS = 24 * 60 * 60;

export const b64u = (b: Uint8Array) => Buffer.from(b).toString("base64url");
export const fromB64u = (s: string) => Buffer.from(s, "base64url");

export interface PushSubscription { readonly endpoint: string; readonly p256dh: Uint8Array; readonly auth: Uint8Array }

/**
 * RFC 8291 §3 and §4: the message body for one subscription, a single aes128gcm record. The header is salt, record size,
 * key id length and the sender's public key. `asPrivate` and `salt` are only passed in by the Appendix A test. Otherwise they
 * are fresh for each message.
 */
export function encryptPush(plaintext: Uint8Array, sub: { p256dh: Uint8Array; auth: Uint8Array }, fixed: { asPrivate?: Uint8Array; salt?: Uint8Array } = {}): Buffer {
  if (plaintext.length > RECORD_SIZE - 17) throw new Error("push payload too large");
  const ecdh = createECDH("prime256v1");
  if (fixed.asPrivate) ecdh.setPrivateKey(Buffer.from(fixed.asPrivate)); else ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey(); // uncompressed, 65 bytes
  const uaPublic = Buffer.from(sub.p256dh);
  const secret = ecdh.computeSecret(uaPublic);
  const salt = Buffer.from(fixed.salt ?? randomBytes(16));
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync("sha256", secret, Buffer.from(sub.auth), keyInfo, 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const c = createCipheriv("aes-128-gcm", cek, nonce);
  const body = Buffer.concat([c.update(Buffer.concat([Buffer.from(plaintext), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(asPublic.length, 20);
  return Buffer.concat([header, asPublic, body]);
}

export interface VapidKeys { readonly publicKey: string; readonly privateKey: KeyObject }

/**
 * The server's VAPID key pair, kept in <data>/web-push-vapid.json (0600). It is made on first use. The `wx` write means that when
 * two starts race, one file wins and both read it back.
 */
export function loadVapidKeys(dataDir: string): VapidKeys {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const file = join(dataDir, "web-push-vapid.json");
  const read = () => {
    const jwk = JSON.parse(readFileSync(file, "utf8")) as { kty: string; crv: string; x: string; y: string; d: string };
    if (jwk.kty !== "EC" || jwk.crv !== "P-256" || !jwk.d) throw new Error("web-push-vapid.json is not a P-256 private key");
    return { publicKey: b64u(Buffer.concat([Buffer.from([4]), fromB64u(jwk.x), fromB64u(jwk.y)])), privateKey: createPrivateKey({ key: jwk, format: "jwk" }) };
  };
  try { return read(); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  try { writeFileSync(file, JSON.stringify(privateKey.export({ format: "jwk" })), { mode: 0o600, flag: "wx" }); } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  return read();
}

/** RFC 8292 §2 and §3: the Authorization header for one push service origin. The token lasts 12 hours (the most is 24). */
export function vapidAuth(keys: VapidKeys, endpoint: string, now: Date, contact?: string): string {
  const claims: Record<string, unknown> = { aud: new URL(endpoint).origin, exp: Math.floor(now.getTime() / 1000) + 12 * 60 * 60 };
  if (contact) claims["sub"] = contact;
  const input = `${b64u(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })))}.${b64u(Buffer.from(JSON.stringify(claims)))}`;
  const sig = sign("sha256", Buffer.from(input), { key: keys.privateKey, dsaEncoding: "ieee-p1363" });
  return `vapid t=${input}.${b64u(sig)}, k=${keys.publicKey}`;
}

/** Why a subscription from a browser is refused, or undefined when it is fine. */
export function badSubscription(endpoint: unknown, p256dh: unknown, auth: unknown): string | undefined {
  if (typeof endpoint !== "string" || endpoint.length > PUSH_ENDPOINT_MAX) return "endpoint";
  let u: URL;
  try { u = new URL(endpoint); } catch { return "endpoint"; }
  if (u.protocol !== "https:" || u.username || u.password || u.hash) return "endpoint";
  if (typeof p256dh !== "string" || typeof auth !== "string") return "keys";
  const k = fromB64u(p256dh), a = fromB64u(auth);
  if (k.length !== 65 || k[0] !== 4 || b64u(k) !== p256dh.replace(/=+$/, "")) return "keys";
  if (a.length !== 16 || b64u(a) !== auth.replace(/=+$/, "")) return "keys";
  try { const e = createECDH("prime256v1"); e.generateKeys(); e.computeSecret(k); } catch { return "keys"; } // not a point on the curve
  return undefined;
}

export interface PushSubscriptions {
  list(personId: string): PushSubscription[];
  /** Adds the subscription or moves it to this person. An endpoint belongs to one browser, so to one person. */
  put(personId: string, s: PushSubscription, at: Date): void;
  /** Drops an endpoint. With a person, only if it is that person's. */
  drop(endpoint: string, personId?: string): boolean;
  count(personId: string): number;
  forget(personId: string): void;
  close(): void;
}

export function openSqlitePushSubscriptions(dataDir: string, workspaceId: string): PushSubscriptions {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dataDir, "orcie.db"));
  const setupDone = beginSetup(db);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS push_subs (workspace_id TEXT NOT NULL, endpoint TEXT NOT NULL, person_id TEXT NOT NULL,
      p256dh BLOB NOT NULL, auth BLOB NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (workspace_id, endpoint));
    CREATE INDEX IF NOT EXISTS push_subs_person ON push_subs (workspace_id, person_id);
  `);
  setupDone();
  const list = db.prepare("SELECT endpoint, p256dh, auth FROM push_subs WHERE workspace_id=? AND person_id=? ORDER BY created_at, endpoint");
  const put = db.prepare("INSERT INTO push_subs (workspace_id, endpoint, person_id, p256dh, auth, created_at) VALUES (?,?,?,?,?,?) ON CONFLICT (workspace_id, endpoint) DO UPDATE SET person_id=excluded.person_id, p256dh=excluded.p256dh, auth=excluded.auth, created_at=excluded.created_at");
  const trim = db.prepare("DELETE FROM push_subs WHERE workspace_id=? AND person_id=? AND endpoint NOT IN (SELECT endpoint FROM push_subs WHERE workspace_id=? AND person_id=? ORDER BY created_at DESC, endpoint DESC LIMIT ?)");
  const drop = db.prepare("DELETE FROM push_subs WHERE workspace_id=? AND endpoint=?");
  const dropMine = db.prepare("DELETE FROM push_subs WHERE workspace_id=? AND endpoint=? AND person_id=?");
  const count = db.prepare("SELECT COUNT(*) AS n FROM push_subs WHERE workspace_id=? AND person_id=?");
  const forget = db.prepare("DELETE FROM push_subs WHERE workspace_id=? AND person_id=?");
  return {
    list: (personId) => (list.all(workspaceId, personId) as Array<{ endpoint: string; p256dh: Uint8Array; auth: Uint8Array }>)
      .map((r) => ({ endpoint: r.endpoint, p256dh: new Uint8Array(r.p256dh), auth: new Uint8Array(r.auth) })),
    put: (personId, s, at) => {
      put.run(workspaceId, s.endpoint, personId, s.p256dh, s.auth, at.toISOString());
      trim.run(workspaceId, personId, workspaceId, personId, PUSH_SUBS_PER_PERSON);
    },
    drop: (endpoint, personId) => Number((personId === undefined ? drop.run(workspaceId, endpoint) : dropMine.run(workspaceId, endpoint, personId)).changes) > 0,
    count: (personId) => (count.get(workspaceId, personId) as { n: number }).n,
    forget: (personId) => { forget.run(workspaceId, personId); },
    close: () => db.close(),
  };
}

/** One POST to a push endpoint. */
export type PushPost = (endpoint: string, init: { headers: Record<string, string>; body: Uint8Array; signal: AbortSignal }) => Promise<Response>;

/** The real PushPost: public addresses only, connected to the address that was checked, redirects never followed. */
export function guardedPushPost(resolve: Resolve, tls?: EgressTls): PushPost {
  return async (endpoint, init) => {
    const u = new URL(endpoint);
    const ip = await checkMcpAddress(u, resolve, false);
    return pinnedRequest({ ip, port: u.port ? Number(u.port) : 443, https: true, host: u.hostname.replace(/^\[|\]$/g, "") }, u, { method: "POST", ...init }, tls);
  };
}

/**
 * The channel. The push message is JSON {title, text, link?}, the same notice the inbox gets. A service worker shows it. It
 * sends to all of the member's subscriptions at once. It throws only when none of them took the notice and at least one failed
 * for a reason other than having ended. The notifier then audits notify.failed.
 */
export function webPushChannel(deps: { subs: PushSubscriptions; keys: VapidKeys; post: PushPost; now: () => Date; contact?: string; timeoutMs?: number }): NotificationChannel {
  return {
    id: WEB_PUSH_CHANNEL_ID,
    label: "Browser notifications",
    defaultOn: false,
    async send(to, n: MemberNotification) {
      const subs = deps.subs.list(to.personId);
      if (subs.length === 0) return;
      const payload = Buffer.from(JSON.stringify({ title: n.title, text: n.text, ...(n.link ? { link: n.link } : {}) }));
      const signal = AbortSignal.timeout(deps.timeoutMs ?? 8_000);
      const results = await Promise.allSettled(subs.map(async (s) => {
        const res = await deps.post(s.endpoint, {
          headers: {
            "content-type": "application/octet-stream", "content-encoding": "aes128gcm", ttl: String(TTL_SECONDS), urgency: "normal",
            authorization: vapidAuth(deps.keys, s.endpoint, deps.now(), deps.contact),
          },
          body: encryptPush(payload, s), signal,
        });
        void res.body?.cancel().catch(() => undefined);
        if (res.status === 404 || res.status === 410) { deps.subs.drop(s.endpoint, to.personId); return "gone"; }
        if (res.status < 200 || res.status > 299) throw new Error(`push service answered ${res.status}`);
        return "sent";
      }));
      if (!results.some((r) => r.status === "fulfilled" && r.value === "sent") && results.some((r) => r.status === "rejected")) throw new Error("no push subscription took the notice");
    },
  };
}
