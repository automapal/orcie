// The cloud's HTTP surface. Slice 1: the key list, the wrapping public key, the run upload and a data-free health check.
import { checkCsr } from "./csr.js";
import type { CertOrders } from "./cert-orders.js";
import { NAME_DOMAIN, NAME_STATEMENT_TTL_S, NAME_STATEMENT_TYP } from "@orcie/contract";
import { sign } from "node:crypto";
import { isIP } from "node:net";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { CLOUD_ISSUER, type KeyStore } from "./keystore.js";
import type { GoogleClient } from "./google.js";
import type { Names } from "./names.js";
import type { Activity } from "./activity.js";
import type { Invites } from "./invites.js";
import type { LanDns } from "./lan-dns.js";
import { LAN_DOMAIN } from "./names.js";
import type { Registry } from "./registry.js";
import type { ChatGoogle, ChatReply } from "./chat-google.js";
import { createWeb, type WebOptions } from "./web.js";
import { SITE_CSP, type SiteSource } from "./site.js";
import { createReleases } from "./releases.js";

export interface CloudServerOptions {
  readonly store: KeyStore;
  readonly registry?: Registry;
  readonly names?: Names;
  /** D97(a) slice 3: the certificate orders. Unset (the default) leaves /api/v1/certs closed (404). */
  readonly certs?: CertOrders;
  /** D144: the home-network A records. Unset leaves /api/v1/names/lan-address closed (404) and refuses home-network certificates. */
  readonly lanDns?: LanDns;
  /** D144: the domain home-network names live under. Default LAN_DOMAIN (lan.orcie.automapal.com). */
  readonly lanDomain?: string;
  /** D98: the invite mailbox and its limits. */
  readonly invites?: Invites;
  /** D135: where the relay's signed report of open tunnels is counted. Unset: the route is closed (404). */
  readonly activity?: Activity;
  /** D135: the owner's Google `sub` for /admin (growth page). Unset: /admin does not exist. */
  readonly adminSub?: string;
  /** The cloud's own public origin, used for links it hands out (the /approve page). */
  readonly publicOrigin?: string;
  readonly nowMs?: () => number;
  /** Requests per client address per minute on the public routes. */
  readonly ratePerMinute?: number;
  /** Uploads per client address per minute: its own, tighter bucket, so strangers can't push out the Mac's daily run. */
  readonly uploadsPerMinute?: number;
  /** C0's Google step. With the registry and `subSecret`, it turns on /signin, /approve, Google's callback and the exchange. */
  readonly google?: GoogleClient;
  /** The cloud-only secret the per-instance `sub` is keyed with (32 bytes or more). */
  readonly subSecret?: Buffer;
  /** The domain instance names live under. Default NAME_DOMAIN (user.orcie.automapal.com). */
  readonly nameDomain?: string;
  /** Requests per client address per minute on the browser pages (/signin, its confirmation, /approve, Google's callback): each costs a Google round trip. */
  readonly pagesPerMinute?: number;
  /** Signed mailbox and invite calls per instance per minute (default 60), the per-address ceiling for them (1200) and public name statements per address (600). */
  readonly instancePerMinute?: number;
  readonly signedPerAddressPerMinute?: number;
  readonly statementsPerMinute?: number;
  /** Where the cloud writes an operational line (the /link lockout); default stderr. */
  readonly log?: (line: string) => void;
  /** Lookups signed by the relay (checked first) use their own bucket, so strangers can't spend it and the relay's own checks aren't throttled by them. */
  readonly relayPerMinute?: number;
  /** D74: the official website, served on the cloud's own host for GET and HEAD of its paths (`loadSite`, or `watchSite` so a deployed page is served with no restart, #845). */
  readonly site?: SiteSource;
  /** D139(b): the release mirror's folder (ORCIE_CLOUD_RELEASES_DIR); unset: /releases/* is 404. */
  readonly releasesDir?: string;
  /** D137: email and password sign-in (idp.ts's checker and the public web key). Absent: the email pages are 404. */
  readonly idp?: WebOptions["idp"];
  /** D2038: the shared Google Chat app. Unset: /hooks/google-chat and /api/v1/chat/* are 404. */
  readonly chat?: ChatGoogle;
  /** Google Chat events per client address per minute (Google sends from a shared pool; the app's own global limit is 600). */
  readonly chatHookPerMinute?: number;
}

const PAGES = new Set(["/signin", "/account", "/account/signin", "/signin/confirm", "/approve", "/auth/google/callback", "/link", "/device", "/approve/continue", "/signin/google", "/signin/email", "/auth/email", "/auth/email/action"]);

const MAX_BODY = 256 * 1024;
const CHAT_ROUTES = new Set(["/api/v1/chat/codes", "/api/v1/chat/spaces", "/api/v1/chat/spaces/delete", "/api/v1/chat/call"]);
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

export function createCloudServer(o: CloudServerOptions): { server: Server; bytesOut(): number; webSizes(): { flows: number; codes: number } | undefined } {
  const nowMs = o.nowMs ?? Date.now;
  const limit = limiter(o.ratePerMinute ?? 60, nowMs);
  const limitRelay = limiter(o.relayPerMinute ?? 600, nowMs);
  const limitUpload = limiter(o.uploadsPerMinute ?? 10, nowMs);
  const limitPages = limiter(o.pagesPerMinute ?? 20, nowMs);
  // The signed mailbox calls are limited per instance (after the signature); the per-address limit for them is only a ceiling for
  // junk, high enough for many Orcies behind one address (each polls 12 times a minute). The name statement is public and cheap.
  const limitInstance = limiter(o.instancePerMinute ?? 60, nowMs);
  const limitSignedAddr = limiter(o.signedPerAddressPerMinute ?? 1200, nowMs);
  const limitStatements = limiter(o.statementsPerMinute ?? 600, nowMs);
  const limitChatHook = limiter(o.chatHookPerMinute ?? 600, nowMs);
  let bytesOut = 0;
  const releases = o.releasesDir ? createReleases({ dir: o.releasesDir, nowMs, onBytes: (n) => { bytesOut += n; } }) : undefined;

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

  const web = o.google && o.registry && o.subSecret && o.subSecret.length >= 32
    ? createWeb({ ...(o.adminSub && o.activity ? { admin: { sub: o.adminSub, summary: () => o.activity!.summary() } } : {}), google: o.google, registry: o.registry, store: o.store, ...(o.names ? { names: o.names } : {}), origin: (o.publicOrigin ?? "https://orcie.automapal.com").replace(/\/+$/, ""), nameDomain: o.nameDomain ?? NAME_DOMAIN, lanDomain: o.lanDomain ?? LAN_DOMAIN, subSecret: o.subSecret, nowMs, ...(o.log ? { log: o.log } : {}), ...(o.idp ? { idp: o.idp } : {}) }, { send, json, readBody, address: clientAddress })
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
      const lk = /^\/api\/v1\/names\/([a-z0-9-]{1,64})$/.exec(path);
      const relayCheck = o.names && lk && m === "GET" ? o.names.relayCheck(lk[1]!, req.headers["orcie-relay-iat"], req.headers["orcie-relay-signature"]) : "none";
      const fromRelay = relayCheck === "ok";
      const chatHook = path === "/hooks/google-chat";
      const signedPath = path.startsWith("/api/v1/chat/") || path === "/api/v1/invites" || path === "/api/v1/mailbox" || path === "/api/v1/mailbox/received" || /^\/api\/v1\/invites\/[A-Za-z0-9_-]{1,64}(\/decline)?$/.test(path);
      const statementPath = m === "GET" && /^\/api\/v1\/names\/[A-Za-z0-9_-]{1,64}\/statement$/.test(path);
      const wait = fromRelay ? limitRelay("relay") : (path === "/api/v1/keys/lists" && m === "PUT" ? limitUpload : PAGES.has(path) ? limitPages : chatHook ? limitChatHook : signedPath ? limitSignedAddr : statementPath ? limitStatements : limit)(clientAddress(req));
      if (wait > 0) return json(res, 429, { error: "rate_limited" }, { "retry-after": String(wait) });
      const nowS = Math.floor(nowMs() / 1000);

      // C0's pages and the exchange. Without the Google client they don't exist (404), so nothing can be approved and no name
      // taken without its owner signing in.
      if (web && await web.handle(req, res, url, m)) return;
      if (releases && await releases.handle(req, res, path, m, clientAddress(req))) return;
      const page = o.site?.get(path);
      if (page && (m === "GET" || m === "HEAD")) {
        bytesOut += m === "GET" ? page.body.length : 0;
        res.writeHead(200, { "content-type": page.type, "content-length": page.body.length, "cache-control": "public, max-age=300", "x-content-type-options": "nosniff", "content-security-policy": SITE_CSP, "referrer-policy": "no-referrer", "x-frame-options": "DENY" });
        return void res.end(m === "GET" ? page.body : undefined);
      }
      const chat = o.chat;
      if (chat && (chatHook || CHAT_ROUTES.has(path))) {
        if (m !== "POST") return json(res, 405, { error: "method" });
        const raw = await readBody(req, chatHook ? 1024 * 1024 : path === "/api/v1/chat/call" ? 15 * 1024 * 1024 : 8192);
        if (!raw) return json(res, 413, { error: "too_large" }, { connection: "close" });
        const sig = req.headers["orcie-instance-signature"];
        const r: ChatReply = chatHook ? await chat.hook(raw, req.headers["authorization"])
          : path === "/api/v1/chat/codes" ? chat.registerCode(raw, sig)
          : path === "/api/v1/chat/spaces" ? await chat.bind(raw, sig)
          : path === "/api/v1/chat/spaces/delete" ? chat.unbind(raw, sig)
          : await chat.call(raw, sig);
        if (!r.body) { res.writeHead(r.status, { "content-length": 0, "cache-control": "no-store" }); return void res.end(); }
        return json(res, r.status, r.body);
      }
      if (path === "/healthz") return m === "GET" ? json(res, 200, { ok: true }) : json(res, 405, { error: "method" });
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
      if (o.registry && path === "/api/v1/instances") {
        if (m !== "POST") return json(res, 405, { error: "method" });
        const body = await readJson(req, res);
        if (body === undefined) return;
        const origin = o.publicOrigin ?? "https://orcie.automapal.com";
        // D84 (the signed register, with the instance's nonce): it has a `sig`. Anything else is an older Mac, unchanged.
        if (isRec(body) && body["sig"] !== undefined) {
          const r = o.registry.startD84(body, clientAddress(req));
          if (!r.ok) return r.code === "rate_limited" ? json(res, 429, { error: "rate_limited" }, { "retry-after": "60" }) : json(res, 400, { error: r.code === "malformed" ? "malformed" : "bad_request" });
          return json(res, 200, {
            request_id: r.requestId, challenge: r.challenge, user_code: `${r.userCode.slice(0, 4)}-${r.userCode.slice(4)}`,
            link_url: `${origin}/device?f=${r.linkFlow}`, approve_url: `${origin}/approve?t=${r.approveToken}`, expires_in: 600, interval: 5,
          });
        }
        const r = o.registry.start(isRec(body) ? body["public_key"] : undefined, clientAddress(req), isRec(body) ? body["name"] : undefined);
        if (!r.ok) return r.code === "rate_limited" ? json(res, 429, { error: "rate_limited" }, { "retry-after": "60" }) : json(res, 400, { error: "malformed" });
        return json(res, 200, { request_id: r.requestId, challenge: r.challenge, approve_url: `${origin}/approve?request=${r.requestId}` });
      }
      const reg = /^\/api\/v1\/instances\/([A-Za-z0-9_-]{1,64})\/complete$/.exec(path);
      if (o.registry && reg) {
        if (m !== "POST") return json(res, 405, { error: "method" });
        const body = await readJson(req, res);
        if (body === undefined) return;
        const r = o.registry.complete(reg[1]!, isRec(body) ? body["signature"] : undefined);
        switch (r.status) {
          case "registered": return json(res, 200, { instance_id: r.instanceId, ...(r.idToken ? { name: r.name, id_token: r.idToken } : {}) });
          case "waiting": return json(res, 202, { status: "waiting" });
          case "denied": return json(res, 403, { error: "refused" });
          case "expired": return json(res, 410, { error: r.d84 ? "expired_token" : "request_expired" });
          case "slow_down": return json(res, 429, { error: "slow_down" });
          case "name_taken": return json(res, 409, { error: "name_taken" });
          default: return json(res, 404, { error: "not_found" });
        }
      }
      if (o.activity && o.names && path === "/api/v1/relay/seen" && m === "POST") {
        const raw = await readBody(req, 65_536);
        if (!raw) return json(res, 413, { error: "too_large" }, { connection: "close" });
        // Only the relay's signature opens this route; anything else is the bare 404 every unknown path gets.
        if (!o.names.relaySeenOk(req.headers["orcie-relay-iat"], req.headers["orcie-relay-signature"], raw)) return json(res, 404, { error: "not_found" });
        let ids: unknown;
        try { ids = (JSON.parse(raw.toString("utf8")) as { ids?: unknown }).ids; } catch { return json(res, 400, { error: "bad_body" }); }
        if (!Array.isArray(ids) || ids.length > 1000) return json(res, 400, { error: "bad_body" });
        for (const id of ids) if (typeof id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(id)) { try { o.activity.note(id, "tunnel"); o.registry?.touch(id, "tunnel"); } catch { /* counting never fails the relay */ } }
        res.writeHead(204).end();
        return;
      }
      const inv = o.invites;
      if (inv && (path === "/api/v1/invites" || path === "/api/v1/mailbox" || path === "/api/v1/mailbox/received" || /^\/api\/v1\/invites\/[A-Za-z0-9_-]{1,64}(\/decline)?$/.test(path))) {
        if (m !== "GET" && m !== "POST" && m !== "DELETE") return json(res, 405, { error: "method" });
        const raw = m === "GET" || m === "DELETE" ? Buffer.alloc(0) : await readBody(req, 4096);
        if (!raw) return json(res, 413, { error: "too_large" }, { connection: "close" });
        const r = inv.handle({ method: m, path, raw, headers: req.headers }, limitInstance);
        const ra = r.status === 429 && typeof (r.body as { retry_after?: unknown }).retry_after === "number" ? { "retry-after": String((r.body as { retry_after: number }).retry_after) } : undefined;
        return json(res, r.status, r.body, ra);
      }
      const nm = o.names;
      const certs = o.certs;
      if (nm && certs && path === "/api/v1/certs") {
        if (m !== "POST") return json(res, 405, { error: "method" });
        const raw = await readBody(req, 12288);
        if (!raw) return json(res, 413, { error: "too_large" }, { connection: "close" });
        const a = nm.certAuth(raw, req.headers["orcie-instance-signature"]);
        if (!a.ok) return json(res, a.reply.status, a.reply.body);
        const csr = a.body["csr"], lan = a.body["lan"] === true;
        // D144: `lan: true` orders the home-network name instead, only once the instance has reported an address for it.
        if (lan && (!o.lanDns || !nm.lanAddresses(a.instanceId)?.addresses.length)) return json(res, 409, { error: "no_lan_address" });
        const fqdn = `${a.name}.${lan ? o.lanDomain ?? LAN_DOMAIN : o.nameDomain ?? NAME_DOMAIN}`;
        if (typeof csr !== "string" || !checkCsr(csr, fqdn).ok) return json(res, 400, { error: "csr_invalid" });
        const r = certs.start(a.instanceId, fqdn, csr); // the order, its limits and its revoke are all keyed by the full address
        // D144: past the week's cap the order is queued: the instance says "ready by <time>" and keeps polling.
        if (r.ok) return json(res, 202, { order_id: r.orderId, ...(r.readyBy !== undefined ? { status: "queued", ready_by: Math.ceil(r.readyBy / 1000) } : {}) });
        if (r.why === "order_in_progress") return json(res, 409, { error: "order_in_progress" });
        return json(res, 429, { error: "rate_limited", retry_after: r.retryAfter ?? 60 }, { "retry-after": String(r.retryAfter ?? 60) });
      }
      const cget = /^\/api\/v1\/certs\/([0-9a-f-]{36})$/.exec(path);
      if (nm && certs && cget) {
        if (m !== "GET") return json(res, 405, { error: "method" });
        const id = req.headers["orcie-instance-id"];
        if (!nm.certPollAuth(id, cget[1]!, req.headers["orcie-instance-iat"], req.headers["orcie-instance-signature"])) return json(res, 404, { error: "not_found" });
        const st = certs.get(id as string, cget[1]!);
        if (!st) return json(res, 404, { error: "not_found" });
        if (st.status === "pending") return json(res, 202, { status: "pending" });
        if (st.status === "queued") return json(res, 202, { status: "queued", ready_by: Math.ceil(st.readyBy! / 1000) });
        if (st.status === "done") return json(res, 200, { chain_pem: st.chain });
        return json(res, st.error === "acme_timeout" ? 504 : 502, { error: st.error, ...(st.acmeType ? { acme_type: st.acmeType } : {}) });
      }
      // D144: the instance's signed report of its home-network addresses; the cloud writes the A records when the set changed.
      // POST only: "lan-address" is a valid name too, so its relay lookup (GET /api/v1/names/{name}) still falls through.
      if (nm && path === "/api/v1/names/lan-address" && m === "POST") {
        if (!o.lanDns) return json(res, 404, { error: "not_found" });
        const raw = await readBody(req, 4096);
        if (!raw) return json(res, 413, { error: "too_large" }, { connection: "close" });
        const r = nm.lanReport(raw, req.headers["orcie-instance-signature"]);
        if (!r.ok) return json(res, r.reply.status, r.reply.body, r.reply.status === 429 ? { "retry-after": "600" } : undefined);
        const fqdn = `${r.name}.${o.lanDomain ?? LAN_DOMAIN}`;
        if (r.changed) {
          try { await o.lanDns.set(fqdn, r.addresses); } catch { return json(res, 502, { error: "dns_failed" }); } // nothing stored: the next report tries again
          nm.lanWritten(r.instanceId, r.name, r.addresses);
        }
        return json(res, 200, { name: fqdn, addresses: r.addresses });
      }
      // #3242: the instance's signed member set (the pairwise subs of its cloud-linked people), for the cloud home's member list.
      if (nm && path === "/api/v1/instances/members") {
        if (m !== "POST") return json(res, 405, { error: "method" });
        const raw = await readBody(req, 128 * 1024);
        if (!raw) return json(res, 413, { error: "too_large" }, { connection: "close" });
        const r = nm.membersReport(raw, req.headers["orcie-instance-signature"]);
        return json(res, r.status, r.body, r.status === 429 ? { "retry-after": "600" } : undefined);
      }
      if (nm && path === "/api/v1/names") {
        if (m !== "POST") return json(res, 405, { error: "method" });
        const raw = await readBody(req, 4096);
        if (!raw) return json(res, 413, { error: "too_large" }, { connection: "close" });
        const r = nm.claim(raw, req.headers["orcie-instance-signature"]);
        return json(res, r.status, r.body);
      }
      if (nm && path === "/api/v1/instances/delete") {
        if (m !== "POST") return json(res, 405, { error: "method" });
        const raw = await readBody(req, 4096);
        if (!raw) return json(res, 413, { error: "too_large" }, { connection: "close" });
        const r = nm.deleteInstance(raw, req.headers["orcie-instance-signature"]);
        return json(res, r.status, r.body);
      }
      const comp = /^\/api\/v1\/names\/([A-Za-z0-9_-]{1,64})\/complete$/.exec(path);
      if (nm && comp) {
        if (m !== "POST") return json(res, 405, { error: "method" });
        const raw = await readBody(req, 4096);
        if (!raw) return json(res, 413, { error: "too_large" }, { connection: "close" });
        const r = nm.complete(comp[1]!, raw, req.headers["orcie-instance-signature"]);
        return json(res, r.status, r.body);
      }
      // D94: is a name free? Public, no signature, the general per-address limit; the answer says only taken, held, reserved or
      // invalid. `key` (the asking instance's public key, optional) makes its own name count as free.
      if (nm && path === "/api/v1/name-check") {
        if (m !== "GET") return json(res, 405, { error: "method" });
        const name = url.searchParams.get("name") ?? "", key = url.searchParams.get("key") ?? undefined;
        if (name.length > 64 || (key !== undefined && !/^[A-Za-z0-9_-]{43}$/.test(key))) return json(res, 400, { error: "malformed" });
        return json(res, 200, { name, ...nm.availability(name, key) });
      }
      // D101 (c4-rooms.md §3.2): the name statement, public and under the general per-address limit. A JWS `orcie-name+jwt`
      // signed by the current key of the root-signed list, so another Orcie trusts it only through that chain, never the bare
      // answer. `exp` is at most an hour away and never after the signing key's own expiry. Unknown, invalid and revoked: 404.
      const st = /^\/api\/v1\/names\/([A-Za-z0-9_-]{1,64})\/statement$/.exec(path);
      if (nm && st) {
        if (m !== "GET") return json(res, 405, { error: "method" });
        const what = nm.statementFor(st[1]!);
        if (!what) return json(res, 404, { error: "not_found" });
        const key = o.store.signingKey(nowS);
        if (!key) return json(res, 503, { error: "no_signing_key" });
        const enc = (v: unknown): string => Buffer.from(JSON.stringify(v)).toString("base64url");
        const head = `${enc({ alg: "EdDSA", typ: NAME_STATEMENT_TYP, kid: key.kid })}.${enc({ iss: o.publicOrigin ?? CLOUD_ISSUER, name: st[1], instance_id: what.instanceId, public_key: what.publicKey, iat: nowS, exp: Math.min(nowS + NAME_STATEMENT_TTL_S, key.exp) })}`;
        return send(res, 200, `${head}.${sign(null, Buffer.from(head), key.key).toString("base64url")}`, "application/jose", { "cache-control": "no-store" });
      }
      const look = /^\/api\/v1\/names\/([a-z0-9-]{1,64})$/.exec(path);
      if (nm && look) {
        if (m !== "GET") return json(res, 405, { error: "method" });
        const r = nm.lookup(look[1]!, req.headers["orcie-relay-iat"], req.headers["orcie-relay-signature"], relayCheck);
        return json(res, r.status, r.body);
      }
      return json(res, 404, { error: "not_found" });
    })().catch(() => { if (!res.headersSent) json(res, 500, { error: "internal" }); else res.destroy(); });
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  return { server, bytesOut: () => bytesOut, webSizes: () => web?.sizes() };
}
