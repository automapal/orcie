// The cloud's HTTP surface. Slice 1: the key list, the wrapping public key, the run upload and a data-free health check.
import { createPublicKey, verify, type KeyObject } from "node:crypto";
import { isIP } from "node:net";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { KeyStore } from "./keystore.js";
import type { GoogleClient } from "./google.js";
import type { NameStore } from "./names.js";
import type { Registry } from "./registry.js";
import { createWeb } from "./web.js";

export interface CloudServerOptions {
  readonly store: KeyStore;
  readonly registry?: Registry;
  /** The cloud's own public origin, used for links it hands out (the /approve page). */
  readonly publicOrigin?: string;
  readonly nowMs?: () => number;
  /** Requests per client address per minute on the public routes. */
  readonly ratePerMinute?: number;
  /** Uploads per client address per minute: its own, tighter bucket, so strangers can't push out the Mac's daily run. */
  readonly uploadsPerMinute?: number;
  /** C1 names. Without it the name routes answer 404. */
  readonly names?: NameStore;
  /** The relay's public key, pinned in config (never fetched): only it may look names up. */
  readonly relayKey?: KeyObject;
  /** C0's Google step. With the registry and `subSecret`, it turns on /signin, /approve, Google's callback and the exchange. */
  readonly google?: GoogleClient;
  /** The cloud-only secret the per-instance `sub` is keyed with (32 bytes or more). */
  readonly subSecret?: Buffer;
  /** The domain instance names live under. Default orcie.automapal.com. */
  readonly nameDomain?: string;
  /** Requests per client address per minute on the browser pages (/signin, /approve, Google's callback): each costs a Google round trip. */
  readonly pagesPerMinute?: number;
}

const PAGES = new Set(["/signin", "/approve", "/auth/google/callback"]);

export const LABEL_CLAIM = "orcie-c1-claim\n";
export const LABEL_LOOKUP = "orcie-c1-lookup\n";
const DRIFT_S = 30;
const NONCE = /^[A-Za-z0-9_-]{16,128}$/;
const INSTANCE = /^[A-Za-z0-9_-]{1,64}$/;
const REQUEST = /^nr_[A-Za-z0-9_-]{24}$/;
const sigOk = (key: KeyObject | undefined, msg: Buffer, sig: unknown): boolean => {
  if (!key || typeof sig !== "string" || !/^[A-Za-z0-9_-]{86}$/.test(sig)) return false;
  try { return verify(null, msg, key, Buffer.from(sig, "base64url")); } catch { return false; }
};
const rawKey = (x: string): KeyObject | undefined => { try { return createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x }, format: "jwk" }); } catch { return undefined; } };

const MAX_BODY = 256 * 1024;
const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

/**
 * The client's address for rate limits. A proxy on the same machine (the relay) says who the client is in `orcie-client-ip`;
 * that header is believed only when the connection itself comes from loopback, and only if it is exactly one valid IP.
 * From any other peer it is ignored, so nobody can pick their own bucket.
 */
export function clientAddress(req: IncomingMessage): string {
  const peer = req.socket.remoteAddress ?? "unknown";
  const h = req.headers["orcie-client-ip"];
  if (LOOPBACK.has(peer) && typeof h === "string" && isIP(h) !== 0) return h.toLowerCase();
  return peer;
}

/** A fixed-window counter per client address; windows are dropped when they end, so memory stays bounded. */
function limiter(perMinute: number, nowMs: () => number): (ip: string) => number {
  const hits = new Map<string, { start: number; n: number }>();
  return (ip) => {
    const now = nowMs();
    if (hits.size > 10_000) for (const [k, v] of hits) if (now - v.start >= 60_000) hits.delete(k);
    const h = hits.get(ip);
    if (!h || now - h.start >= 60_000) { hits.set(ip, { start: now, n: 1 }); return 0; }
    h.n++;
    return h.n > perMinute ? Math.max(1, Math.ceil((60_000 - (now - h.start)) / 1000)) : 0;
  };
}

export function createCloudServer(o: CloudServerOptions): { server: Server; bytesOut(): number } {
  const nowMs = o.nowMs ?? Date.now;
  const limit = limiter(o.ratePerMinute ?? 60, nowMs);
  const limitUpload = limiter(o.uploadsPerMinute ?? 10, nowMs);
  const limitPages = limiter(o.pagesPerMinute ?? 20, nowMs);
  let bytesOut = 0;

  const send = (res: ServerResponse, status: number, body: string, type = "application/json", extra: Record<string, string> = {}): void => {
    bytesOut += Buffer.byteLength(body);
    res.writeHead(status, { "content-type": type, "content-length": Buffer.byteLength(body), "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; frame-ancestors 'none'", "referrer-policy": "no-referrer", ...extra });
    res.end(body);
  };
  const json = (res: ServerResponse, status: number, v: unknown, extra: Record<string, string> = {}): void => send(res, status, JSON.stringify(v), "application/json", { "cache-control": "no-store", ...extra });

  const readBody = (req: IncomingMessage, max = MAX_BODY): Promise<Buffer | undefined> => new Promise((done) => {
    const chunks: Buffer[] = [];
    let n = 0;
    let over = false;
    // Past the cap the rest is read and thrown away, so the 413 reaches the client instead of a reset connection.
    req.on("data", (c: Buffer) => { n += c.length; if (over) return; if (n > max) { over = true; chunks.length = 0; done(undefined); } else chunks.push(c); });
    req.on("end", () => done(over ? undefined : Buffer.concat(chunks)));
    req.on("error", () => done(undefined));
  });

  /**
   * C1 (cloud-connect.md, "C1 interface"). Instance calls are signed with the registered instance key over a labelled message
   * plus the raw body; the relay's lookup is signed with the relay's pinned key. A bad signature, an unknown instance or another
   * instance's request all get the same 404 with no detail.
   */
  const names = async (req: IncomingMessage, res: ServerResponse, path: string, m: string, nowS: number): Promise<void> => {
    const store = o.names!;
    const nf = () => json(res, 404, { error: "not_found" });
    // An instance's signed body: {instance_id, nonce, iat, ...}, iat within 30 s, the nonce new.
    const signed = async (): Promise<{ instanceId: string; body: Record<string, unknown> } | undefined> => {
      const raw = await readBody(req);
      if (!raw) return undefined;
      let body: unknown;
      try { body = JSON.parse(raw.toString("utf8")); } catch { return undefined; }
      if (typeof body !== "object" || body === null || Array.isArray(body)) return undefined;
      const b = body as Record<string, unknown>;
      const id = b["instance_id"], nonce = b["nonce"], iat = b["iat"];
      if (typeof id !== "string" || !INSTANCE.test(id) || typeof nonce !== "string" || !NONCE.test(nonce) || typeof iat !== "number" || !Number.isSafeInteger(iat) || Math.abs(iat - nowS) > DRIFT_S) return undefined;
      const inst = store.instance(id);
      if (!inst || !sigOk(rawKey(inst.publicKey), Buffer.concat([Buffer.from(LABEL_CLAIM), raw]), req.headers["orcie-instance-signature"])) return undefined;
      if (!store.useNonce(id, nonce)) return undefined;
      return { instanceId: id, body: b };
    };
    if (path === "/api/v1/names") {
      if (m !== "POST") return json(res, 405, { error: "method" });
      const s = await signed();
      if (!s) return nf();
      const r = store.claim(s.instanceId, s.body["name"] as string);
      if (!r.ok) return r.code === "name_taken" ? json(res, 409, { error: "name_taken" }) : r.code === "unknown_instance" || r.code === "nonce_reused" ? nf() : json(res, 400, { error: r.code });
      const origin = (o.publicOrigin ?? "https://orcie.automapal.com").replace(/\/+$/, "");
      return json(res, 200, { request_id: r.requestId, approve_url: `${origin}/approve?${new URLSearchParams({ purpose: "name", request: r.requestId })}` });
    }
    const done = /^\/api\/v1\/names\/([^/]+)\/complete$/.exec(path);
    if (done) {
      if (m !== "POST") return json(res, 405, { error: "method" });
      if (!REQUEST.test(done[1]!)) { req.resume(); return nf(); }
      const s = await signed();
      if (!s) return nf();
      const r = store.complete(done[1]!, s.instanceId);
      switch (r.kind) {
        case "waiting": return json(res, 202, { state: "waiting" });
        // name_changed: the instance had another name, so it ends every session (QA: a cookie for the old name must not live on).
        case "approved": return json(res, 200, { name: r.name, name_changed: r.changed });
        case "refused": return json(res, 403, { error: "refused" });
        case "not_found": return nf();
        case "error": return json(res, r.code === "name_taken" || r.code === "name_held" ? 409 : 400, { error: r.code });
      }
    }
    const look = /^\/api\/v1\/names\/([a-z0-9-]{1,40})$/.exec(path);
    if (look && m === "GET") {
      const name = look[1]!;
      const iat = Number(req.headers["orcie-relay-iat"]);
      if (!o.relayKey || !Number.isSafeInteger(iat) || Math.abs(iat - nowS) > DRIFT_S || !sigOk(o.relayKey, Buffer.from(`${LABEL_LOOKUP}${name}\n${iat}`), req.headers["orcie-relay-signature"])) return nf();
      const v = store.lookup(name);
      if (!v) return nf();
      return json(res, 200, { name: v.name, instance_id: v.instanceId, public_key: v.publicKey, revoked: v.revoked });
    }
    req.resume();
    return nf();
  };

  const web = o.google && o.registry && o.subSecret && o.subSecret.length >= 32
    ? createWeb({ google: o.google, registry: o.registry, store: o.store, ...(o.names ? { names: o.names } : {}), origin: (o.publicOrigin ?? "https://orcie.automapal.com").replace(/\/+$/, ""), nameDomain: o.nameDomain ?? "orcie.automapal.com", subSecret: o.subSecret, nowMs }, { send, json, readBody })
    : undefined;

  const readJson = async (req: IncomingMessage, res: ServerResponse): Promise<unknown> => {
    const raw = await readBody(req, 4096);
    if (!raw) { json(res, 413, { error: "too_large" }, { connection: "close" }); return undefined; }
    try { return JSON.parse(raw.toString("utf8")); } catch { json(res, 400, { error: "malformed" }); return undefined; }
  };

  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", "http://cloud.invalid");
      const path = url.pathname;
      const m = req.method ?? "GET";
      // The relay's lookups come from one address for every name; they are signed, so they skip the per-address limit.
      const relayLookup = m === "GET" && path.startsWith("/api/v1/names/") && req.headers["orcie-relay-signature"] !== undefined;
      const wait = relayLookup ? 0 : (path === "/api/v1/keys/lists" && m === "PUT" ? limitUpload : PAGES.has(path) ? limitPages : limit)(clientAddress(req));
      if (wait > 0) return json(res, 429, { error: "rate_limited" }, { "retry-after": String(wait) });
      const nowS = Math.floor(nowMs() / 1000);

      if (path === "/healthz") return m === "GET" ? json(res, 200, { ok: true, bytes_out: bytesOut }) : json(res, 405, { error: "method" });
      if (path === "/api/v1/keys") {
        if (m !== "GET") return json(res, 405, { error: "method" });
        const cur = o.store.currentList(nowS);
        if (!cur) return json(res, 503, { error: "no_key_list" });
        return send(res, 200, cur.token, "application/jose", { "cache-control": "public, max-age=60" });
      }
      if (path === "/api/v1/wrapping-key") {
        if (m !== "GET") return json(res, 405, { error: "method" });
        return json(res, 200, { id: o.store.wrappingId, x: o.store.wrappingPublic });
      }
      if (path === "/api/v1/keys/lists") {
        if (m !== "PUT") return json(res, 405, { error: "method" });
        const raw = await readBody(req);
        if (!raw) return json(res, 413, { error: "too_large" }, { connection: "close" });
        let body: unknown;
        try { body = JSON.parse(raw.toString("utf8")); } catch { return json(res, 400, { error: "malformed" }); }
        const r = o.store.importRun(body);
        return r.ok ? json(res, 200, { lists: r.lists, keys: r.keys }) : json(res, r.code === "version_not_higher" || r.code === "key_conflict" ? 409 : 400, { error: r.code });
      }
      // C0's pages and the exchange. Without the Google client they don't exist (404), so nothing can be approved and no name
      // taken without its owner signing in.
      if (web && await web.handle(req, res, url, m)) return;
      if (o.names && (path === "/api/v1/names" || path.startsWith("/api/v1/names/"))) return names(req, res, path, m, nowS);
      if (o.registry && path === "/api/v1/instances") {
        if (m !== "POST") return json(res, 405, { error: "method" });
        const body = await readJson(req, res);
        if (body === undefined) return;
        const r = o.registry.start(isRec(body) ? body["public_key"] : undefined, clientAddress(req));
        if (!r.ok) return r.code === "rate_limited" ? json(res, 429, { error: "rate_limited" }, { "retry-after": "60" }) : json(res, 400, { error: "malformed" });
        const origin = o.publicOrigin ?? "https://orcie.automapal.com";
        return json(res, 200, { request_id: r.requestId, challenge: r.challenge, approve_url: `${origin}/approve?request=${r.requestId}` });
      }
      const reg = /^\/api\/v1\/instances\/([A-Za-z0-9_-]{1,64})\/complete$/.exec(path);
      if (o.registry && reg) {
        if (m !== "POST") return json(res, 405, { error: "method" });
        const body = await readJson(req, res);
        if (body === undefined) return;
        const r = o.registry.complete(reg[1]!, isRec(body) ? body["signature"] : undefined);
        switch (r.status) {
          case "registered": return json(res, 200, { instance_id: r.instanceId });
          case "waiting": return json(res, 202, { status: "waiting" });
          case "denied": return json(res, 403, { error: "refused" });
          case "expired": return json(res, 410, { error: "request_expired" });
          default: return json(res, 404, { error: "not_found" });
        }
      }
      return json(res, 404, { error: "not_found" });
    })().catch(() => { if (!res.headersSent) json(res, 500, { error: "internal" }); else res.destroy(); });
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  return { server, bytesOut: () => bytesOut };
}
