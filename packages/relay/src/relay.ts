// C1 relay (cloud-connect.md, "C1 interface"). One listener: the tunnel endpoint on `tunnelHost` (instances connect out to it
// and prove they hold their name's key), and every `{name}.user.orcie.automapal.com` request (one label under NAME_DOMAIN) routed down that name's tunnel.
// It ends TLS itself (certificate and key read from files, reloaded when they change); no instance ever opens a port.
import { randomBytes } from "node:crypto";
import { readFileSync, unwatchFile, watchFile } from "node:fs";
import { createServer as httpServer, request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as httpsServer } from "node:https";
import { createSecureContext, TLSSocket, type SecureContext } from "node:tls";
import { createServer as netServer, type Socket } from "node:net";
import { Duplex } from "node:stream";
import { checkName, NAME_DOMAIN } from "@orcie/contract";
import { DATA_CHUNK, Decoder, encode, FRAME, json, type Frame } from "./frames.js";
import { errorPage, hostCount, nameOfHost, originForm, RELAY_ERRORS, type RelayError } from "./host.js";
import { OFF_MARK, OFF_MARK_VALUE, OFF_UPGRADE_RESPONSE, offlineHeaders, offlinePage, pickLang } from "./offline-page.js";
import { hashedAsset, type TrafficCap } from "./cap.js";
import type { Lookups, NameRecord } from "./lookup.js";

/** Filled in by routeName when a linked name has no open tunnel. */
type Offline = { rec?: NameRecord; name?: string };
import { rawOf, tunnelMessage, verifyWith } from "./proof.js";
import { ALERT_UNRECOGNIZED_NAME, HELLO_MAX, parseClientHello } from "./sni.js";

export interface RelayOptions {
  readonly tunnelHost: string;
  readonly lookups: Lookups;
  readonly cap: TrafficCap;
  readonly domain?: string;
  /** TLS from files, reloaded when they change. Absent (tests only): plain HTTP. */
  readonly tls?: { readonly certFile: string; readonly keyFile: string };
  readonly log?: (line: Record<string, unknown>) => void;
  readonly handshakeMs?: number;
  /** How often the certificate files are checked for a change (default 30 s). */
  readonly tlsReloadMs?: number;
  /** How often open tunnels are looked up again (a revoked name's tunnel is closed). */
  readonly recheckMs?: number;
  /** #2038 §5 (tests): how long a push waits for the instance's PUSH_ACK. Default PUSH_ACK_MS. */
  readonly pushAckMs?: number;
  /** How long a body held at PRE_SESSION_BODY waits for the instance (default PRE_SESSION_WAIT_MS). */
  readonly preSessionWaitMs?: number;
  /**
   * D74: the cloud's own host (`orcie.automapal.com`, exact match only) is sent to the cloud on 127.0.0.1:`port`, with the
   * visitor's real address in `orcie-client-ip`. Absent: that host is refused like any other bad host.
   */
  readonly api?: { readonly host: string; readonly port: number };
  /**
   * D97(a): route by the TLS ClientHello's SNI before any TLS work. An instance's name whose tunnel said `passthrough` is carried
   * as raw bytes the relay never decrypts; the cloud's own host and the tunnel host are ended here with `tls`. Needs `tls`.
   * `terminate` (default true, the rollout's mixed mode): a name whose tunnel has no `passthrough` is still ended here; false
   * refuses such tunnels at HELLO and such names at the ClientHello.
   */
  readonly sni?: { readonly terminate?: boolean; readonly helloMs?: number; readonly windowMs?: number; readonly sweepMs?: number };
}
/** D97(a): per visitor address, new passthrough connections a minute and open ones at once. */
export const PASSTHROUGH_PER_MINUTE = 60;
export const PASSTHROUGH_OPEN_PER_IP = 20;

/** Hop-by-hop headers (RFC 9110 7.6.1) and the relay's own: never passed on either way. */
const HOP = new Set(["connection", "keep-alive", "proxy-connection", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade", "expect", "orcie-auth", "orcie-client-ip", OFF_MARK]);
const pass = (h: IncomingHttpHeaders | Record<string, unknown>): Record<string, string | string[]> => {
  const out: Record<string, string | string[]> = {};
  for (const [k, v] of Object.entries(h)) {
    const key = k.toLowerCase();
    if (HOP.has(key) || v === undefined) continue;
    if (typeof v === "string" || (Array.isArray(v) && v.every((x) => typeof x === "string"))) out[key] = v as string | string[];
  }
  return out;
};
/** Headers a visitor could use to claim another address: never passed to the cloud (it believes only `orcie-client-ip`, set here). */
const CLAIMED_ADDRESS = ["x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-real-ip", "forwarded", "true-client-ip", "cf-connecting-ip"];
/** The address the cloud keys its limits by: an IPv4 client seen on a dual-stack socket as `::ffff:a.b.c.d` is just `a.b.c.d`. */
const plainAddress = (ip: string) => (/^::ffff:\d+\.\d+\.\d+\.\d+$/i.test(ip) ? ip.slice(7) : ip);
/**
 * The relay's own marks and credentials: never taken from a visitor on the way to the cloud. Every other header goes on as sent,
 * including `orcie-instance-signature` (an instance's signed claim, name completion and sign-in exchange).
 */
const RELAY_OWN = ["orcie-client-ip", "orcie-auth", "orcie-relay-iat", "orcie-relay-signature"];
/** The relay's signed name lookup at the cloud: never reachable through the cloud's own host. */
const LOOKUP_PATH = /^\/api\/v1\/names\/[^/]+\/?$/;
/** Requests to the cloud's own host from one address, open at once; more are refused (429). */
export const CLOUD_STREAMS_PER_IP = 16;
/** The cloud's own bodies are small (its own cap is 256 KB); a request for its host is cut past this. */
export const CLOUD_BODY_MAX = 256 * 1024;
/** One request for the cloud's own host, start to finish. */
export const CLOUD_REQUEST_MS = 30_000;
/** A visitor's request head must be in within this (the server's headersTimeout). */
export const HEADERS_MS = 15_000;
const HSTS = "max-age=31536000";
/** The Host compared against the cloud's own: lower case, without a `:port` and without one trailing dot. */
export const apiHostOf = (host: unknown): string | undefined => {
  if (typeof host !== "string" || host.length > 300) return undefined;
  return host.toLowerCase().replace(/:\d{1,5}$/, "").replace(/\.$/, "");
};

type HttpStream = { kind: "http"; res: ServerResponse; ip: string; path: string; page: boolean; lang: unknown; head: boolean; session?: boolean; bodyOk: boolean; answered: boolean; pre: number; preMax: number; charged: boolean; sent: number; limit: number; stop?: () => void; release?: () => void };
type UpStream = { kind: "up"; sock: Duplex; ip: string; charged: boolean; settle: () => void; head: Buffer | undefined; pending: Buffer[]; pendingBytes: number };
/** Bytes of a visitor's body (or, for an upgrade, of what it sends before the 101) let through before the instance says it is a session's. */
export const PRE_SESSION_BODY = 256 * 1024;
export const PRE_SESSION_UPGRADE = 16 * 1024;
/** How long a body held at PRE_SESSION_BODY waits for the instance to say it is a session's before it is refused. */
export const PRE_SESSION_WAIT_MS = 10_000;
/** Requests from one address whose session isn't known yet, open at once; more are refused (429). */
export const PRE_SESSION_STREAMS_PER_IP = 8;
/** Tunnel connections from one address that haven't finished their handshake, open at once. */
export const HANDSHAKES_PER_IP = 8;
/** #644 C1: names whose last tunnel time this relay keeps, oldest dropped first. */
export const SEEN_HERE_MAX = 10_000;
type TlsStream = { kind: "tls"; sock: Socket; ip: string };
/** #2038 §5: a push waiting for its PUSH_ACK. `done` is called once: whoever takes the stream out of `streams` calls it. */
type PushStream = { kind: "push"; timer: NodeJS.Timeout; done: (r: PushOutcome) => void };
type Stream = HttpStream | UpStream | TlsStream | PushStream;
/** #2038 §5: the relay's answer to the cloud for one push [automapal-orcie-fe-3]. `no_tunnel` is the listener's 404. */
export type PushOutcome = { result: "no_tunnel" | "delivered" | "timeout" | "cap_reached" | "offline" } | { result: "refused"; code: string };
/** The ack must reach the relay within this long of the PUSH, by the relay's clock; otherwise RESET and `timeout`. */
export const PUSH_ACK_MS = 5_000;
/** The largest push body (the cloud's own cap on a Chat event is 1 MB) and envelope the relay carries. */
export const PUSH_BODY_MAX = 1024 * 1024;
export const PUSH_ENVELOPE_MAX = 8 * 1024;
const PUSH_CODE = /^[a-z_]{1,32}$/;

class Tunnel {
  readonly streams = new Map<number, Stream>();
  private next = 1;
  name = ""; instanceId = ""; key = ""; ready = false; passthrough = false; ip = "";
  /** #388: the instance's last answer here was its off page (cloud access off); any other answer clears it. */
  off = false; shaken: () => void = () => {};
  constructor(readonly sock: Duplex, readonly challenge: string) {}
  send(type: number, stream: number, payload?: Buffer | string | object) { if (!this.sock.destroyed) this.sock.write(encode(type, stream, payload)); }
  data(stream: number, b: Buffer) { for (let i = 0; i < b.length; i += DATA_CHUNK) this.send(FRAME.DATA, stream, b.subarray(i, i + DATA_CHUNK)); }
  open(s: Stream): number { const id = this.next; this.next += 2; this.streams.set(id, s); return id; }
}

export interface Relay {
  /** The listening server: with `sni` it is the raw front that reads each ClientHello, else the HTTP(S) server itself. */
  readonly server: Server;
  close(): void;
  tunnels(): string[];
  /** D135: the instance ids of the tunnels open now (ready ones only), for the daily count of active installs. */
  instances(): string[];
  /** D97(a): addresses the passthrough limits still remember (tests: it empties once their minute is up). */
  trackedAddresses(): number;
  /** The 80% warning, down the tunnel(s) it concerns: "global" for every tunnel, or one name. */
  notice(scope: string, pct: number): void;
  /** #2038 §5: carry a cloud-signed push down `name`'s tunnel (terminated or passthrough) and wait for the instance's ack. */
  push(name: string, envelope: string, body: Buffer): Promise<PushOutcome>;
}

export function createRelay(o: RelayOptions): Relay {
  const domain = o.domain ?? NAME_DOMAIN;
  const log = o.log ?? ((l) => console.log(JSON.stringify({ t: new Date().toISOString(), ...l })));
  const tunnels = new Map<string, Tunnel>();
  // #644 C1: when this relay last saw each name's tunnel go (ms). The cloud's tunnel_seen only moves on the seen report (every
  // 10 min), so an Orcie that connected and dropped in between would otherwise be worded "never connected". [automapal-orcie-fe-3]
  const seenHere = new Map<string, number>();
  const sawTunnel = (name: string) => { seenHere.delete(name); seenHere.set(name, Date.now()); if (seenHere.size > SEEN_HERE_MAX) seenHere.delete(seenHere.keys().next().value!); };
  // Per-address counters of things still open: requests not yet known to be a session's, and unfinished tunnel handshakes.
  const preOpen = new Map<string, number>();
  const shakes = new Map<string, number>();
  const cloudOpen = new Map<string, number>();
  const bump = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
  const drop = (m: Map<string, number>, k: string) => { const n = (m.get(k) ?? 0) - 1; if (n > 0) m.set(k, n); else m.delete(k); };
  const offline = (res: ServerResponse, rec: NameRecord, name: string | undefined, acceptLanguage: unknown, head: boolean) => {
    // The cloud's day first; this relay's own record only when the cloud has none yet (the seen report hasn't run since).
    const seen = rec.tunnelSeenMs ?? (name === undefined ? undefined : seenHere.get(name));
    const body = offlinePage(seen === undefined ? "never" : "offline", pickLang(acceptLanguage), seen);
    if (!res.headersSent) res.writeHead(RELAY_ERRORS.instance_offline.status, { ...offlineHeaders(body), "x-orcie-relay-error": "instance_offline" });
    res.end(head ? undefined : body);
  };
  // #388: the off page, the relay's own copy (never the instance's bytes): a 503, not counted against any allowance.
  const offPage = (res: ServerResponse, acceptLanguage: unknown, head: boolean) => {
    const body = offlinePage("off", pickLang(acceptLanguage));
    if (!res.headersSent) res.writeHead(503, { ...offlineHeaders(body), connection: "close" });
    res.end(head ? undefined : body);
  };
  const page = (res: ServerResponse, code: RelayError) => { const p = errorPage(code); if (!res.headersSent) res.writeHead(p.status, p.headers); res.end(p.body); };
  const rawPage = (sock: Duplex, code: RelayError) => {
    const p = errorPage(code);
    sock.end(`HTTP/1.1 ${p.status} ${code}\r\n${Object.entries(p.headers).map(([k, v]) => `${k}: ${v}`).join("\r\n")}\r\ncontent-length: ${Buffer.byteLength(p.body)}\r\nconnection: close\r\n\r\n${p.body}`);
  };
  const closeTunnel = (name: string, why: string) => {
    const t = tunnels.get(name);
    if (!t) return;
    tunnels.delete(name);
    t.send(FRAME.NOTICE, 0, { kind: "closed", why });
    t.sock.end(); setTimeout(() => t.sock.destroy(), 1000).unref();
    log({ ev: "tunnel_closed", name, why });
  };
  // The cap: past the global one every tunnel closes; past a name's share, that name's.
  const afterCount = (name: string) => {
    if (o.cap.used() >= o.cap.cfg.globalBytes) for (const n of [...tunnels.keys()]) closeTunnel(n, "cap_reached");
    else if (!o.cap.open(name)) closeTunnel(name, "cap_reached");
  };

  /** Where a request for `host` goes: the live tunnel of a name the cloud vouches for now, or a refusal. */
  async function route(host: unknown, rawHeaders: string[], ip: string, why?: Offline): Promise<{ t: Tunnel; name: string } | RelayError> {
    const name = hostCount(rawHeaders) === 1 ? nameOfHost(host, domain) : undefined;
    if (!name) return "bad_host";
    return routeName(name, ip, why);
  }
  /** `why`, when given, gets the name's record when the answer is "instance_offline" because no tunnel is open (#644). */
  async function routeName(name: string, ip: string, why?: Offline): Promise<{ t: Tunnel; name: string } | RelayError> {
    // A name not in the cache costs a request to the cloud: each visitor gets only a few of those a minute.
    if (!o.lookups.cached(name) && !o.lookups.allowNew(ip)) return "rate_limited";
    const l = await o.lookups.get(name);
    if (l.kind === "unreachable") return "cloud_unreachable";
    if (l.kind === "unknown") { closeTunnel(name, "name_unknown"); return "name_unknown"; }
    // The cap before the tunnel: reaching it closes the tunnel, and the visitor should see why.
    if (!o.cap.open(name)) return "cap_reached";
    const t = tunnels.get(name);
    if (!t) { if (why) Object.assign(why, { rec: l.rec, name }); return "instance_offline"; }
    if (t.instanceId !== l.rec.instanceId || t.key !== rawOf(l.rec.publicKey)) { closeTunnel(name, "key_changed"); if (why) Object.assign(why, { rec: l.rec, name }); return "instance_offline"; }
    return { t, name };
  }

  // A visitor's body that is no longer wanted is not read: once the answer is out, its connection is closed.
  const stopReading = (req: IncomingMessage, res: ServerResponse) => {
    req.removeAllListeners("data"); req.pause();
    if (!res.headersSent) res.setHeader("connection", "close");
    const cut = () => { if (!req.complete) req.socket.destroy(); };
    if (res.writableFinished) cut(); else res.once("finish", cut);
  };

  /**
   * D74: a request for the cloud's own host goes to the cloud on loopback. `orcie-client-ip` is always the address this socket
   * came from (a visitor's own value, or any forwarded-for header, is dropped), so the cloud's per-address limits hold. Its bytes
   * count toward the global cap only, never a name's share; past the global cap it is refused like every name. The relay's own
   * signed lookups are not reachable this way (nor are its headers passed on: RELAY_OWN), a body is at most CLOUD_BODY_MAX, and the whole request at most CLOUD_REQUEST_MS.
   */
  function toCloud(req: IncomingMessage, res: ServerResponse, ip: string, api: { host: string; port: number }) {
    const refuse = (code: RelayError) => { stopReading(req, res); page(res, code); };
    if (o.cap.used() >= o.cap.cfg.globalBytes) return refuse("cap_reached");
    let path: string;
    try { path = new URL(req.url ?? "/", "http://cloud.invalid").pathname; } catch { return refuse("not_found"); }
    // The name lookup (a GET) is the relay's own route to the cloud, never a visitor's (whatever the signature headers say). Other methods
    // on the same shape pass: POST /api/v1/names/lan-address is the instance's home-network report (D144), refused here on 0.1.121.
    if (LOOKUP_PATH.test(path) && (req.method === "GET" || req.method === "HEAD")) return refuse("not_found");
    const declared = Number(req.headers["content-length"] ?? 0);
    if (!Number.isFinite(declared) || declared > CLOUD_BODY_MAX) return refuse("too_large");
    // Requests open at once from one address to the cloud: their own count, apart from names' streams (a page's parallel loads
    // there never eat into a visitor's budget at an instance, nor the other way round).
    if ((cloudOpen.get(ip) ?? 0) >= CLOUD_STREAMS_PER_IP) return refuse("rate_limited");
    bump(cloudOpen, ip);
    let open = true;
    const settle = () => { if (open) { open = false; drop(cloudOpen, ip); } };
    const headers = pass(req.headers);
    for (const k of Object.keys(headers)) if (CLAIMED_ADDRESS.includes(k) || RELAY_OWN.includes(k)) delete headers[k];
    headers["host"] = api.host;
    headers["orcie-client-ip"] = plainAddress(ip);
    const up = httpRequest({ host: "127.0.0.1", port: api.port, method: req.method, path: req.url ?? "/", headers });
    const fail = (code: RelayError) => { up.destroy(); if (!res.headersSent) refuse(code); else res.destroy(); };
    up.setTimeout(CLOUD_REQUEST_MS, () => fail("cloud_unreachable"));
    const deadline = setTimeout(() => fail("cloud_unreachable"), CLOUD_REQUEST_MS);
    deadline.unref();
    up.on("response", (r) => {
      const h = pass(r.headers);
      h["strict-transport-security"] = HSTS;
      res.writeHead(r.statusCode ?? 502, h);
      r.on("data", (c: Buffer) => { o.cap.addGlobal(c.length); });
      r.pipe(res);
      r.on("error", () => res.destroy());
    });
    up.on("error", () => fail("cloud_unreachable"));
    let body = 0;
    req.on("data", (c: Buffer) => {
      o.cap.addGlobal(c.length);
      body += c.length;
      if (body > CLOUD_BODY_MAX) { req.unpipe(up); fail("too_large"); }
    });
    req.pipe(up);
    res.on("close", () => { clearTimeout(deadline); settle(); if (!res.writableFinished) up.destroy(); });
  }

  async function onRequest(req: IncomingMessage, res: ServerResponse) {
    const ip = visitorIp(req.socket);
    // Behind the SNI front every socket has a recorded address; a blank one is a bug, and nothing is forwarded without it.
    if (!ip && o.sni) { log({ ev: "ip_unknown" }); stopReading(req, res); return page(res, "instance_offline"); }
    // Public entry: origin-form targets only. An absolute-form or `//host` target is refused as a bad host, never routed on.
    if (!originForm(req.url)) { stopReading(req, res); return page(res, "bad_host"); }
    if (o.api && hostCount(req.rawHeaders) === 1 && apiHostOf(req.headers.host) === o.api.host) return toCloud(req, res, ip, o.api);
    const off: Offline = {};
    const r = await route(req.headers.host, req.rawHeaders, ip, off);
    if (typeof r === "string") {
      stopReading(req, res);
      // #644: a linked name with no tunnel says whether it has ever connected, and since when it hasn't, and how to connect it.
      if (r === "instance_offline" && off.rec) return offline(res, off.rec, off.name, req.headers["accept-language"], req.method === "HEAD");
      return page(res, r);
    }
    const { t } = r;
    const path = req.url ?? "/";
    // Parallel requests from one address, each sending a body before the instance has answered, would get past the per-address
    // and per-name limits for traffic without a session: only a few may be open at once.
    if ((preOpen.get(ip) ?? 0) >= PRE_SESSION_STREAMS_PER_IP) { stopReading(req, res); return page(res, "rate_limited"); }
    bump(preOpen, ip);
    let pending = true;
    const settle = () => { if (pending) { pending = false; drop(preOpen, ip); } };
    // A page load (the app shell, its assets, the icon) is counted apart from the API (0.0.102): GET or HEAD, outside /api.
    const isPage = (req.method === "GET" || req.method === "HEAD") && path !== "/api" && !path.startsWith("/api/") && !path.startsWith("/api?");
    const s: HttpStream = { kind: "http", res, ip, path, page: isPage, lang: req.headers["accept-language"], head: req.method === "HEAD", bodyOk: false, answered: false, pre: 0, preMax: PRE_SESSION_BODY, charged: false, sent: 0, limit: Infinity };
    const id = t.open(s);
    // The visitor's address goes in the frame, never as a header the visitor could have set (pass() drops orcie-client-ip).
    t.send(FRAME.REQUEST, id, { method: req.method, path, headers: pass(req.headers), ip: s.ip });
    // Every body byte is counted as it arrives. Until the instance says the request is a session's (SESSION, or a RESPONSE with
    // the mark), it counts as traffic without a session and at most PRE_SESSION_BODY of it goes down the tunnel.
    // Past it the relay stops reading (the visitor waits) until the instance says so, or refuses after PRE_SESSION_WAIT_MS.
    let held: Buffer | undefined;
    let wait: NodeJS.Timeout | undefined;
    let why: RelayError = "too_large";
    const count = (c: Buffer) => {
      if (!s.bodyOk) {
        // The first body byte before a session costs one request without a session from this address, and needs the name's
        // budget for such traffic. Refused: nothing more goes down until the instance says the request is a session's.
        if (!s.charged) { s.charged = true; if (!o.cap.allowUnauthRequest(s.ip)) { s.preMax = 0; why = "rate_limited"; } }
        if (!o.cap.openUnauth(t.name) && s.preMax > s.pre) { s.preMax = s.pre; why = "cap_reached"; }
      }
      o.cap.add(t.name, c.length, s.bodyOk); afterCount(t.name);
    };
    const forward = (c: Buffer) => { if (!s.bodyOk) s.pre += c.length; t.data(id, c); };
    s.release = () => {
      clearTimeout(wait); wait = undefined;
      if (held) { const h = held; held = undefined; forward(h); }
      endIfDone();
      req.resume();
    };
    req.on("data", (c: Buffer) => {
      if (s.answered && !s.bodyOk) return;
      count(c); // as it arrives, whether it goes on or not
      if (!s.bodyOk && s.pre + c.length > s.preMax) {
        if (held) { held = Buffer.concat([held, c]); req.pause(); return; }
        const room = s.preMax - s.pre;
        if (room > 0) forward(c.subarray(0, room));
        held = c.subarray(Math.max(room, 0));
        req.pause();
        wait = setTimeout(() => {
          held = undefined;
          if (t.streams.delete(id)) t.send(FRAME.RESET, id);
          stopReading(req, res); page(res, why);
        }, o.preSessionWaitMs ?? PRE_SESSION_WAIT_MS);
        wait.unref();
        return;
      }
      forward(c);
    });
    res.on("close", () => { clearTimeout(wait); settle(); });
    s.release = ((rel) => () => { settle(); rel(); })(s.release);
    let ended = false;
    const endIfDone = () => { if (ended && !held && t.streams.has(id)) t.send(FRAME.END, id); };
    req.on("end", () => { ended = true; endIfDone(); });
    s.stop = () => stopReading(req, res);
    res.on("close", () => { if (t.streams.delete(id) && !res.writableFinished) t.send(FRAME.RESET, id); });
  }

  function onHttpFrame(t: Tunnel, f: Frame, s: HttpStream) {
    const { res } = s;
    if (f.type === FRAME.SESSION) { s.bodyOk = true; s.release?.(); return; }
    if (f.type === FRAME.RESPONSE) {
      const h = json(f.payload);
      const status = Number(h?.["status"]);
      if (!h || !Number.isInteger(status) || status < 200 || status > 599) { t.streams.delete(f.stream); t.send(FRAME.RESET, f.stream); return page(res, "instance_offline"); }
      const headers = (typeof h["headers"] === "object" && h["headers"] !== null ? h["headers"] : {}) as Record<string, unknown>;
      // #388: the instance's off page isn't counted: the visitor gets the relay's own copy, a 503 however often it is reloaded.
      t.off = status === 503 && headers[OFF_MARK] === OFF_MARK_VALUE;
      if (t.off) { t.streams.delete(f.stream); t.send(FRAME.RESET, f.stream); s.answered = true; s.stop?.(); return offPage(res, s.lang, s.head); }
      // The instance marks a signed-in session's responses; the relay limits every response without it, and strips the mark.
      s.session = headers["orcie-auth"] === "session";
      s.answered = true;
      if (s.session) { s.bodyOk = true; s.release?.(); }
      // Answered without a session: the rest of the visitor's body is not read, nor sent on.
      else s.stop?.();
      if (!s.session) {
        // A request already charged for its body isn't charged again.
        const refuse = !s.charged && !o.cap.allowUnauthRequest(s.ip, s.page ? "page" : "api") ? "rate_limited" : !o.cap.openUnauth(t.name) ? "cap_reached" : undefined;
        if (refuse) { t.streams.delete(f.stream); t.send(FRAME.RESET, f.stream); return page(res, refuse); }
        s.limit = hashedAsset(s.path) ? Infinity : o.cap.cfg.unauthResponseBytes;
        const cl = Number(headers["content-length"]);
        if (Number.isFinite(cl) && cl > s.limit) { t.streams.delete(f.stream); t.send(FRAME.RESET, f.stream); res.destroy(); return; }
      }
      res.writeHead(status, pass(headers));
      return;
    }
    if (f.type === FRAME.DATA) {
      if (!res.headersSent) return; // no body before the head
      s.sent += f.payload.length;
      o.cap.add(t.name, f.payload.length, s.session === true); afterCount(t.name);
      if (s.sent > s.limit) { t.streams.delete(f.stream); t.send(FRAME.RESET, f.stream); res.destroy(); return; }
      res.write(f.payload);
      return;
    }
    if (f.type === FRAME.END) { t.streams.delete(f.stream); if (!res.headersSent) page(res, "instance_offline"); else res.end(); return; }
    if (f.type === FRAME.RESET) { t.streams.delete(f.stream); if (!res.headersSent) page(res, "instance_offline"); else res.destroy(); }
  }

  async function onNameUpgrade(req: IncomingMessage, sock: Duplex, head: Buffer) {
    sock.on("error", () => {});
    const ip = visitorIp(req.socket);
    if (!ip && o.sni) { log({ ev: "ip_unknown" }); return rawPage(sock, "instance_offline"); }
    if (!originForm(req.url)) return rawPage(sock, "bad_host");
    const r = await route(req.headers.host, req.rawHeaders, ip);
    if (typeof r === "string") return rawPage(sock, r);
    const { t } = r;
    // Before the instance's 101 nobody is known to be signed in: the per-address limit for traffic without a session applies.
    // #388: except while the instance's last answer was its off page. The charge then waits for its answer (only if that isn't
    // the off page again), and only a few such upgrades from one address may be open at once.
    const charged = !t.off;
    if (charged && !o.cap.allowUnauthRequest(ip)) return rawPage(sock, "rate_limited");
    if (!charged && (preOpen.get(ip) ?? 0) >= PRE_SESSION_STREAMS_PER_IP) return rawPage(sock, "rate_limited");
    if (!o.cap.openUnauth(t.name)) return rawPage(sock, "cap_reached");
    let pending = !charged;
    if (pending) bump(preOpen, ip);
    const settle = () => { if (pending) { pending = false; drop(preOpen, ip); } };
    const s: UpStream = { kind: "up", sock, ip, charged, settle, head: Buffer.alloc(0), pending: [], pendingBytes: 0 };
    const id = t.open(s);
    // The whole request goes down as it came (an upgrade needs its Connection and Upgrade headers), minus the relay's own mark.
    const headers: Record<string, string | string[]> = {};
    for (const [k, v] of Object.entries(req.headers)) if (k !== "orcie-auth" && k !== "orcie-client-ip" && v !== undefined) headers[k] = v as string | string[];
    t.send(FRAME.UPGRADE, id, { method: req.method, path: req.url ?? "/", headers, ip });
    // What the visitor sends before a session's 101 is held here (at most PRE_SESSION_UPGRADE), counted as traffic without a
    // session, and sent on only once the 101 has come.
    const fromVisitor = (c: Buffer) => {
      if (s.head !== undefined) {
        s.pendingBytes += c.length;
        o.cap.add(t.name, c.length, false); afterCount(t.name);
        if (s.pendingBytes > PRE_SESSION_UPGRADE) { if (t.streams.delete(id)) t.send(FRAME.RESET, id); sock.destroy(); return; }
        s.pending.push(c); return;
      }
      o.cap.add(t.name, c.length, true); afterCount(t.name);
      t.data(id, c);
    };
    if (head.length) fromVisitor(head);
    sock.on("data", fromVisitor);
    // This server keeps sockets half-open, so a visitor that ends its side gives "end", never "close": pass the end down (the
    // instance's side ends too) and end ours. Without this an upgraded stream stayed open at the instance until it timed out.
    sock.on("end", () => { if (t.streams.delete(id)) t.send(FRAME.END, id); sock.end(); });
    sock.on("close", () => { settle(); if (t.streams.delete(id)) t.send(FRAME.RESET, id); });
  }

  function onUpFrame(t: Tunnel, f: Frame, s: UpStream) {
    if (f.type === FRAME.DATA) {
      o.cap.add(t.name, f.payload.length, s.head === undefined); afterCount(t.name);
      if (s.head === undefined) { s.sock.write(f.payload); return; }
      // The instance's response head: only a 101 for a signed-in session goes through (no unauthenticated WebSockets), mark stripped.
      s.head = Buffer.concat([s.head, f.payload]);
      const end = s.head.indexOf("\r\n\r\n");
      if (end < 0) { if (s.head.length > 16 * 1024) { t.streams.delete(f.stream); t.send(FRAME.RESET, f.stream); s.sock.destroy(); } return; }
      const lines = s.head.subarray(0, end).toString("latin1").split("\r\n");
      const rest = s.head.subarray(end + 4);
      const session = lines.some((l) => /^orcie-auth:\s*session\s*$/i.test(l));
      s.settle();
      // #388: the instance's off answer: the same 503 as the raw-TLS path, the mark stripped, and not counted.
      t.off = /^HTTP\/1\.1 503 /.test(lines[0] ?? "") && lines.some((l) => new RegExp(`^${OFF_MARK}:\\s*${OFF_MARK_VALUE}\\s*$`, "i").test(l));
      if (t.off) { t.streams.delete(f.stream); t.send(FRAME.RESET, f.stream); s.sock.end(OFF_UPGRADE_RESPONSE); return; }
      if (!s.charged) { s.charged = true; if (!o.cap.allowUnauthRequest(s.ip)) { t.streams.delete(f.stream); t.send(FRAME.RESET, f.stream); return rawPage(s.sock, "rate_limited"); } }
      if (!/^HTTP\/1\.1 101 /.test(lines[0] ?? "") || !session) {
        if (!/^HTTP\/1\.1 101 /.test(lines[0] ?? "")) s.sock.write(s.head); // a refusal from the instance goes back as it is
        t.streams.delete(f.stream); t.send(FRAME.RESET, f.stream); s.sock.end(); return;
      }
      s.head = undefined;
      s.sock.write(`${lines.filter((l) => !/^orcie-auth:/i.test(l)).join("\r\n")}\r\n\r\n`);
      if (rest.length) s.sock.write(rest);
      for (const c of s.pending.splice(0)) t.data(f.stream, c);
      return;
    }
    if (f.type === FRAME.END || f.type === FRAME.RESET) { t.streams.delete(f.stream); s.sock.end(); }
  }

  function onTunnel(req: IncomingMessage, sock: Duplex) {
    sock.on("error", () => {});
    if (req.url !== "/tunnel" || String(req.headers.upgrade ?? "").toLowerCase() !== "orcie-tunnel") { sock.end("HTTP/1.1 404 Not Found\r\nconnection: close\r\n\r\n"); return; }
    const ip = visitorIp(req.socket);
    if (!ip && o.sni) { log({ ev: "ip_unknown" }); return rawPage(sock, "bad_host"); }
    // Unfinished handshakes from one address are few at a time: each HELLO may cost a lookup at the cloud.
    if ((shakes.get(ip) ?? 0) >= HANDSHAKES_PER_IP) return rawPage(sock, "rate_limited");
    bump(shakes, ip);
    let shaking = true;
    const shaken = () => { if (shaking) { shaking = false; drop(shakes, ip); } };
    sock.write("HTTP/1.1 101 Switching Protocols\r\nupgrade: orcie-tunnel\r\nconnection: Upgrade\r\n\r\n");
    const t = new Tunnel(sock, randomBytes(32).toString("base64url"));
    t.ip = ip; t.shaken = shaken;
    const dec = new Decoder();
    const timer = setTimeout(() => { if (!t.ready) sock.destroy(); }, o.handshakeMs ?? 10_000);
    t.send(FRAME.CHALLENGE, 0, { challenge: t.challenge });
    sock.on("data", (c: Buffer) => {
      let frames: Frame[];
      try { frames = dec.push(c); } catch { sock.destroy(); return; }
      for (const f of frames) void onTunnelFrame(t, f, timer);
    });
    // #644 C1: an Orcie whose server stopped sends a FIN; the tunnel is gone then, not at some later timeout. [automapal-orcie-fe-3]
    sock.on("end", () => sock.destroy());
    sock.on("close", () => {
      clearTimeout(timer); shaken();
      if (t.ready) sawTunnel(t.name);
      if (t.ready && tunnels.get(t.name) === t) { tunnels.delete(t.name); log({ ev: "tunnel_gone", name: t.name }); }
      for (const [, s] of t.streams) {
        if (s.kind === "http") { if (!s.res.headersSent) page(s.res, "instance_offline"); else s.res.destroy(); }
        else if (s.kind === "push") s.done({ result: "offline" });
        else s.sock.destroy();
      }
      t.streams.clear();
    });
  }

  async function onTunnelFrame(t: Tunnel, f: Frame, timer: NodeJS.Timeout) {
    if (f.stream === 0) {
      if (f.type === FRAME.PING) return t.send(FRAME.PONG, 0, f.payload);
      if (f.type !== FRAME.HELLO || t.ready || t.name) return;
      const h = json(f.payload);
      const name = h?.["name"], instanceId = h?.["instance_id"];
      t.name = typeof name === "string" ? name : "-";
      const no = (why: string) => { log({ ev: "tunnel_refused", name: typeof name === "string" ? name.slice(0, 40) : "", why }); t.send(FRAME.NOTICE, 0, { kind: "refused", why }); t.sock.end(); };
      if (typeof name !== "string" || checkName(name) !== "ok" || typeof instanceId !== "string") return no("bad_hello");
      // A held "not found" is never trusted for a tunnel: the owner may have claimed the name seconds ago, while a visitor's
      // request (or an earlier HELLO) filled the cache. Dropping it makes this a new lookup, so the per-address limit below applies.
      if (o.lookups.cachedUnknown?.(name)) o.lookups.forget(name);
      // Same rule as a visitor's request: a name not in the cache costs the cloud a lookup, a few a minute per address.
      if (!o.lookups.cached(name) && !o.lookups.allowNew(t.ip)) return no("rate_limited");
      const l = await o.lookups.get(name);
      if (l.kind === "unreachable") return no("cloud_unreachable");
      if (l.kind === "unknown") return no("name_unknown");
      // A claim stored at the cloud is not enough: the instance proves it holds that exact key, over this connection's challenge.
      if (l.rec.instanceId !== instanceId || !verifyWith(l.rec.publicKey, tunnelMessage(t.challenge), h?.["signature"])) return no("bad_proof");
      const passthrough = h?.["passthrough"] === true;
      if (o.sni?.terminate === false && !passthrough) return no("passthrough_required");
      if (!o.cap.open(name)) return no("cap_reached");
      clearTimeout(timer); t.shaken();
      Object.assign(t, { instanceId, key: rawOf(l.rec.publicKey), ready: true, passthrough });
      const old = tunnels.get(name);
      if (old) { tunnels.delete(name); old.send(FRAME.NOTICE, 0, { kind: "closed", why: "replaced" }); old.sock.end(); log({ ev: "tunnel_replaced", name }); }
      tunnels.set(name, t);
      log({ ev: "tunnel_up", name });
      t.send(FRAME.READY, 0, { name });
      t.send(FRAME.NOTICE, 0, { kind: "traffic", ...o.cap.view(name) });
      return;
    }
    if (!t.ready) return;
    const s = t.streams.get(f.stream);
    if (!s) return;
    if (s.kind === "push") onPushFrame(t, f, s); else if (s.kind === "http") onHttpFrame(t, f, s); else if (s.kind === "tls") onTlsFrame(t, f, s); else onUpFrame(t, f, s);
  }

  /** #2038 §5: the instance's answer to a push. Only the first PUSH_ACK counts; one after the 5 s finds no stream and is dropped. */
  function onPushFrame(t: Tunnel, f: Frame, s: PushStream) {
    if (f.type === FRAME.PUSH_ACK) {
      t.streams.delete(f.stream);
      const a = json(f.payload);
      const code = a?.["code"];
      if (a?.["ok"] === true) { t.send(FRAME.PUSH_DONE, f.stream); s.done({ result: "delivered" }); }
      else if (typeof code === "string" && PUSH_CODE.test(code)) s.done({ result: "refused", code });
      else { t.send(FRAME.RESET, f.stream); log({ ev: "push_bad_ack", name: t.name }); s.done({ result: "offline" }); }
      o.cap.add(t.name, f.payload.length, true); afterCount(t.name);
      return;
    }
    if (f.type === FRAME.RESET || f.type === FRAME.END) { t.streams.delete(f.stream); s.done({ result: "offline" }); }
  }

  function push(name: string, envelope: string, body: Buffer): Promise<PushOutcome> {
    const t = tunnels.get(name);
    const now = (r: PushOutcome) => { log({ ev: "push", name, result: r.result }); return Promise.resolve(r); };
    if (!t?.ready) return now({ result: "no_tunnel" });
    // Over the cap the push is refused like any other traffic: the cloud tells the sender the Orcie is offline.
    if (!o.cap.open(name)) return now({ result: "cap_reached" });
    if (envelope.length === 0 || envelope.length > PUSH_ENVELOPE_MAX || body.length > PUSH_BODY_MAX) return now({ result: "offline" });
    return new Promise((resolve) => {
      let id = 0;
      const s: PushStream = {
        kind: "push",
        timer: setTimeout(() => {
          if (t.streams.get(id) !== s) return;
          t.streams.delete(id); t.send(FRAME.RESET, id); s.done({ result: "timeout" });
        }, o.pushAckMs ?? PUSH_ACK_MS),
        done: (r) => { clearTimeout(s.timer); log({ ev: "push", name, result: r.result, ...(r.result === "refused" ? { code: r.code } : {}) }); resolve(r); },
      };
      s.timer.unref();
      id = t.open(s);
      const head = JSON.stringify({ envelope });
      t.send(FRAME.PUSH, id, head); t.data(id, body); t.send(FRAME.END, id);
      o.cap.add(name, Buffer.byteLength(head) + body.length, true); afterCount(name);
    });
  }

  /** A passthrough stream's frames: raw bytes for the visitor, counted for the name's share and the global cap, never read. */
  function onTlsFrame(t: Tunnel, f: Frame, s: TlsStream) {
    if (f.type === FRAME.DATA) { o.cap.add(t.name, f.payload.length, true); afterCount(t.name); s.sock.write(f.payload); return; }
    if (f.type === FRAME.END) { t.streams.delete(f.stream); s.sock.end(); return; }
    if (f.type === FRAME.RESET) { t.streams.delete(f.stream); s.sock.destroy(); }
  }

  // D97(a): the raw front. Reads only the ClientHello (at most HELLO_MAX bytes, within helloMs), then either carries the connection
  // down a passthrough tunnel untouched, or gives it, bytes and all, to the HTTPS server that ends TLS for the relay's own hosts.
  const tlsOpen = new Map<string, number>();
  const tlsRecent = new Map<string, number[]>();
  const window = o.sni?.windowMs ?? 60_000;
  // An address is forgotten once its minute is up and it has nothing open, even if its last connection closed inside the minute.
  const sweep = setInterval(() => { const now = Date.now(); for (const [ip, ts] of tlsRecent) if (!ts.some((x) => now - x < window) && !tlsOpen.has(ip)) tlsRecent.delete(ip); }, o.sni?.sweepMs ?? 60_000);
  sweep.unref();
  const refuseTls = (sock: Socket) => { sock.end(ALERT_UNRECOGNIZED_NAME); setTimeout(() => sock.destroy(), 1000).unref(); };
  function onFront(sock: Socket) {
    sock.on("error", () => {});
    const ip = sock.remoteAddress ?? "";
    let buf = Buffer.alloc(0);
    const timer = setTimeout(() => sock.destroy(), o.sni?.helloMs ?? 10_000);
    timer.unref();
    const onData = (c: Buffer) => {
      buf = Buffer.concat([buf, c]);
      if (buf.length > HELLO_MAX + 5) { clearTimeout(timer); sock.destroy(); return; }
      const h = parseClientHello(buf);
      if (h.kind === "need_more") return;
      clearTimeout(timer); sock.off("data", onData); sock.pause();
      if (h.kind === "bad") return void sock.destroy();
      void decide(sock, ip, h.sni, buf).catch(() => sock.destroy());
    };
    sock.on("data", onData);
    sock.resume(); // the server was made with pauseOnConnect, so nothing is read before this
    sock.on("close", () => clearTimeout(timer));
  }
  // The replay stream is wrapped in a TLSSocket, which has no remoteAddress of its own: the TLS socket is made here (public API) and
  // its visitor recorded against it, so the HTTP server's `req.socket` finds it. Plain connections use their own address.
  const visitors = new WeakMap<object, string>();
  const visitorIp = (s: Duplex & { remoteAddress?: string }): string => s.remoteAddress ?? visitors.get(s) ?? "";
  // A socket's own TLS wrapper reads its handle, not what was pushed back with unshift, so the ClientHello would be lost. The
  // connection goes to the HTTPS server as a stream that replays what was read, then carries on with the socket.
  const terminateHere = (sock: Socket, buf: Buffer) => {
    const through = new Duplex({
      read() { /* fed below */ },
      write(c: Buffer, _e, cb) { if (sock.destroyed) cb(); else sock.write(c, () => cb()); },
      final(cb) { sock.end(); cb(); },
      destroy(e, cb) { sock.destroy(); cb(e); },
    });
    Object.assign(through, { remoteAddress: sock.remoteAddress, remotePort: sock.remotePort, remoteFamily: sock.remoteFamily });
    through.push(buf);
    sock.on("data", (c: Buffer) => { if (!through.push(c)) sock.pause(); });
    through.on("drain", () => sock.resume());
    sock.on("end", () => through.push(null));
    sock.on("close", () => through.destroy());
    sock.resume();
    const ts = new TLSSocket(through, { isServer: true, secureContext: secure });
    visitors.set(ts, sock.remoteAddress ?? "");
    ts.on("error", () => {});
    const hs = setTimeout(() => ts.destroy(), o.sni?.helloMs ?? 10_000); hs.unref();
    ts.once("secure", () => clearTimeout(hs)); ts.once("close", () => clearTimeout(hs));
    inner.emit("connection", ts);
  };
  // Anything the relay won't carry as raw bytes: in mixed mode (the rollout) it is ended here as it is today, so a visitor still
  // gets the relay's own page (offline, unknown name, bad host); with `terminate: false` it gets the TLS alert and a close.
  const notCarried = (sock: Socket, buf: Buffer) => (o.sni?.terminate === false ? refuseTls(sock) : terminateHere(sock, buf));
  async function decide(sock: Socket, ip: string, sni: string | undefined, buf: Buffer) {
    if (sni === undefined) return notCarried(sock, buf);
    if (sni === o.tunnelHost || sni === o.api?.host) return terminateHere(sock, buf);
    const name = nameOfHost(sni, domain);
    if (name === undefined) return notCarried(sock, buf);
    const r = await routeName(name, ip);
    if (typeof r === "string") return notCarried(sock, buf);
    const { t } = r;
    if (!t.passthrough) return notCarried(sock, buf);
    // Per address: new passthrough connections a minute and open ones at once, closed right after the ClientHello. Only for what is
    // carried raw: a name still ended here (today's instances) has the limits it always had.
    const now = Date.now();
    const recent = (tlsRecent.get(ip) ?? []).filter((x) => now - x < window);
    if (recent.length >= PASSTHROUGH_PER_MINUTE || (tlsOpen.get(ip) ?? 0) >= PASSTHROUGH_OPEN_PER_IP) { tlsRecent.set(ip, recent); return void sock.destroy(); }
    recent.push(now); tlsRecent.set(ip, recent);
    const s: TlsStream = { kind: "tls", sock, ip };
    const id = t.open(s);
    bump(tlsOpen, ip);
    t.send(FRAME.OPEN_TLS, id, { ip: plainAddress(ip) });
    const toInstance = (c: Buffer) => { o.cap.add(t.name, c.length, true); afterCount(t.name); t.data(id, c); };
    toInstance(buf);
    sock.on("data", toInstance);
    sock.on("end", () => { if (t.streams.has(id)) t.send(FRAME.END, id); sock.end(); });
    sock.on("close", () => { drop(tlsOpen, ip); if (!tlsOpen.has(ip) && !(tlsRecent.get(ip) ?? []).some((x) => Date.now() - x < window)) tlsRecent.delete(ip); if (t.streams.delete(id)) t.send(FRAME.RESET, id); });
    sock.resume();
  }

  const handler = (req: IncomingMessage, res: ServerResponse) => { void onRequest(req, res).catch(() => page(res, "instance_offline")); };
  const readTls = () => ({ cert: readFileSync(o.tls!.certFile), key: readFileSync(o.tls!.keyFile) });
  // With the SNI front the relay makes each TLS socket itself (terminateHere), so the HTTP server underneath is a plain one.
  let secure: SecureContext = o.tls ? createSecureContext(readTls()) : (undefined as unknown as SecureContext);
  const inner: Server = o.tls && !o.sni ? httpsServer(readTls(), handler) : httpServer(handler);
  // (Callers only listen, ask the address and close, which a net server does the same: the type stays the HTTP server's.)
  const server: Server = o.sni && o.tls ? (netServer({ pauseOnConnect: true }, onFront) as unknown as Server) : inner;
  // A slow visitor can't hold a connection open by trickling its request head.
  inner.headersTimeout = HEADERS_MS;
  inner.on("upgrade", (req: IncomingMessage, sock: Duplex, head: Buffer) => {
    const host = String(req.headers.host ?? "");
    if (host === o.tunnelHost && hostCount(req.rawHeaders) === 1) return onTunnel(req, sock);
    void onNameUpgrade(req, sock, head).catch(() => sock.destroy());
  });
  // The certificate and key are reloaded when either file changes (the wildcard is renewed in place).
  if (o.tls) {
    const reload = () => { try { { const c = readTls(); if (o.sni) secure = createSecureContext(c); else (inner as unknown as { setSecureContext(c: object): void }).setSecureContext(c); } log({ ev: "tls_reloaded" }); } catch { log({ ev: "tls_reload_failed" }); } };
    const interval = o.tlsReloadMs ?? 30_000;
    watchFile(o.tls.certFile, { interval }, reload); watchFile(o.tls.keyFile, { interval }, reload);
  }
  // Open tunnels are checked again: a name the cloud no longer vouches for (released, revoked, another key) is closed.
  const recheck = setInterval(() => {
    for (const [name, t] of [...tunnels]) void o.lookups.get(name).then((l) => {
      if (tunnels.get(name) !== t) return;
      t.send(FRAME.NOTICE, 0, { kind: "traffic", ...o.cap.view(name) });
      if (l.kind === "unknown" || (l.kind === "ok" && (l.rec.instanceId !== t.instanceId || rawOf(l.rec.publicKey) !== t.key))) closeTunnel(name, "name_changed");
    });
  }, o.recheckMs ?? 60_000);
  recheck.unref();
  return {
    server,
    push,
    tunnels: () => [...tunnels.keys()],
    instances: () => [...tunnels.values()].filter((t) => t.ready && t.instanceId !== "").map((t) => t.instanceId),
    trackedAddresses: () => new Set([...tlsRecent.keys(), ...tlsOpen.keys()]).size,
    notice(scope, pct) {
      const msg = { kind: "traffic_warning", scope: scope === "global" ? "global" : "name", pct };
      for (const [n, t] of tunnels) if (scope === "global" || scope === n) t.send(FRAME.NOTICE, 0, msg);
    },
    close() {
      clearInterval(recheck); clearInterval(sweep);
      if (o.tls) { unwatchFile(o.tls.certFile); unwatchFile(o.tls.keyFile); }
      for (const n of [...tunnels.keys()]) closeTunnel(n, "relay_stopping");
      server.close();
    },
  };
}
