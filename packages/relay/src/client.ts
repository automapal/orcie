// C1, the instance's side of the tunnel. It connects out to the relay, proves it holds the name's key over the relay's
// challenge, then carries each stream to the instance's own public listener (L2.5 public mode) with Host set to the public name,
// so the listener's own checks (Host, __Host- cookies, 2FA, member approval) decide who gets in. Nothing listens on a public port.
import { createServer as httpServer, request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { request as httpsRequest } from "node:https";
import { connect, isIP, type Socket } from "node:net";
import { createSecureContext, TLSSocket } from "node:tls";
import { Duplex as DuplexStream } from "node:stream";
import { X509Certificate } from "node:crypto";
import type { KeyObject } from "node:crypto";
import type { Duplex } from "node:stream";
import { DATA_CHUNK, Decoder, encode, FRAME, json, type Frame } from "./frames.js";
import { signWith, tunnelMessage } from "./proof.js";
import { hashedAsset } from "./cap.js";
import { hostCount, originForm } from "./host.js";
import { OFF_MARK, OFF_MARK_VALUE, OFF_TEXT_EN, OFF_UPGRADE_RESPONSE, offlineHeaders, offlinePage, pickLang } from "./offline-page.js";
import { PRE_SESSION_BODY, PRE_SESSION_UPGRADE, PRE_SESSION_WAIT_MS, type InstanceLimits } from "./instance-limits.js";

export interface TunnelClientOptions {
  /** The relay's address, e.g. https://relay.orcie.automapal.com (http only for tests). */
  readonly relay: string;
  /** The Host the relay's tunnel endpoint answers on (defaults to the relay URL's host). */
  readonly tunnelHost?: string;
  readonly name: string;
  readonly instanceId: string;
  /** The instance's registered Ed25519 private key (C0). */
  readonly key: KeyObject;
  /** Where streams go: the instance's public listener on this machine. */
  readonly target: { readonly host: string; readonly port: number };
  /** The Host every forwarded request carries: `{name}.user.orcie.automapal.com`. */
  readonly publicHost: string;
  readonly onState?: (s: TunnelState) => void;
  readonly onNotice?: (n: Record<string, unknown>) => void;
  /** Tests: a CA to trust for the relay. */
  readonly ca?: string | Buffer;
  readonly pingMs?: number;
  /** D97(a): the instance's own TLS certificate, when it has an active one. Only then does HELLO say `passthrough`, so the relay
   *  carries this name's TLS raw (OPEN_TLS). Absent or returning undefined: no `passthrough`, as today. */
  readonly passthrough?: () => { readonly cert: string | Buffer; readonly key: string | Buffer } | undefined;
  /** Tests: called for each OPEN_TLS the relay sends (the stream and its visitor address). */
  /** The limits for traffic without a session on carried TLS (the relay can't see it). Defaults to none only for tests of other things. */
  readonly limits?: InstanceLimits;
  readonly certCheckMs?: number;
  /** The owner's switch for cloud access (Settings). While it returns false every request on the address, any path or method,
   *  is answered with the "off" page (offline-page.ts) here: nothing reaches the listener, nothing counts toward the limits. Absent: on. */
  readonly enabled?: () => boolean;
  /** Tests: the clock the certificate's validity is read against (epoch ms). */
  readonly now?: () => number;
  readonly onOpenTls?: (stream: number, ip: string | undefined) => void;
  /** #2038 §5: a cloud push (the envelope and the event body), held until the relay says PUSH_DONE. Answer `{ok: true}` to take it
   *  or `{code}` to refuse it (the relay passes the code to the cloud). Absent: every push is refused with `no_binding`. */
  readonly onPush?: (envelope: string, body: Buffer) => PushAnswer | Promise<PushAnswer>;
  /** The event to hand to the plugin: called only on PUSH_DONE, never before. */
  readonly onPushDelivered?: (envelope: string, body: Buffer) => void;
  /** A push taken with `{ok: true}` and then dropped: RESET (the relay's 5 s ran out), the tunnel closed, or no PUSH_DONE in time. */
  readonly onPushDropped?: (envelope: string, why: "reset" | "closed" | "no_done") => void;
  /** How long a taken push waits for PUSH_DONE (default 10 s). */
  readonly pushDoneMs?: number;
}
export type PushAnswer = { readonly ok: true } | { readonly code: string };
/** #2038 §5: the instance's wait for PUSH_DONE after its ack. */
export const PUSH_DONE_MS = 10_000;
const PUSH_BODY_LIMIT = 1024 * 1024;
const PUSH_CODE = /^[a-z_]{1,32}$/;
export type TunnelState = { kind: "connecting" } | { kind: "ready" } | { kind: "refused"; why: string } | { kind: "closed"; why: string };

/** The English line of the "off" page (#644: the page also says how to turn it on, in the visitor's language, en or zh-CN). */
export const NOT_CONNECTED_TEXT = OFF_TEXT_EN;
/** One static page: no script, no form, no link, no request of its own. 503 (never 429): the instance is not on, nobody is limited. */
const NOT_CONNECTED = { en: offlinePage("off", "en"), "zh-CN": offlinePage("off", "zh-CN") } as const;
export const NOT_CONNECTED_PAGE = NOT_CONNECTED.en;
const notConnected = (acceptLanguage: unknown) => { const body = NOT_CONNECTED[pickLang(acceptLanguage)]; return { body, headers: offlineHeaders(body) }; };
/** The visitor's accept-language from a forwarded head's headers. */
const acceptOf = (headers: unknown): unknown => (headers && typeof headers === "object" ? (headers as Record<string, unknown>)["accept-language"] : undefined);

/** HTTP/1.1 head from parsed headers; Host forced to the public name. */
const rawHead = (method: string, path: string, headers: Record<string, unknown>, host: string): string => {
  const lines = [`${method} ${path} HTTP/1.1`, `host: ${host}`];
  for (const [k, v] of Object.entries(headers)) {
    if (k === "host" || !/^[a-z0-9!#$%&'*+.^_`|~-]+$/.test(k)) continue;
    for (const x of Array.isArray(v) ? v : [v]) if (typeof x === "string" && !/[\r\n]/.test(x)) lines.push(`${k}: ${x}`);
  }
  return `${lines.join("\r\n")}\r\n\r\n`;
};
const safePath = (p: unknown): string | undefined => (typeof p === "string" && p.startsWith("/") && !/[\s\r\n]/.test(p) && p.length <= 8192 ? p : undefined);
const METHOD = /^[A-Z]{3,10}$/;
/** The visitor's address as the relay saw it (IPv4-mapped IPv6 shown as IPv4), for the instance's per-client limits. */
const clientIp = (v: unknown): string | undefined => {
  if (typeof v !== "string" || isIP(v) === 0) return undefined;
  return v.startsWith("::ffff:") && isIP(v.slice(7)) === 4 ? v.slice(7) : v;
};

/** One tunnel connection. Resolves when it closes (with why); the caller reconnects with a backoff. */
export function openTunnel(o: TunnelClientOptions): { done: Promise<TunnelState>; close(): void } {
  const url = new URL(o.relay);
  const secure = url.protocol === "https:";
  const streams = new Map<number, { req?: ReturnType<typeof httpRequest>; sock?: Socket; res?: IncomingMessage; wire?: DuplexStream; ts?: TLSSocket }>();
  /** #2038 §5: pushes by stream: the body as it comes, then (once acked) the wait for PUSH_DONE. */
  const pushes = new Map<number, { envelope: string; chunks: Buffer[]; size: number; phase: "body" | "asking" | "held"; timer?: NodeJS.Timeout }>();
  let tunnel: Duplex | undefined;
  let state: TunnelState = { kind: "connecting" };
  let settle: (s: TunnelState) => void = () => {};
  /** The certificate to serve, or nothing: one past its `notAfter` (a renewal that keeps failing) counts as none. */
  const activeCert = () => {
    const c = o.passthrough?.();
    if (!c) return undefined;
    try { if (new Date(new X509Certificate(c.cert).validTo).getTime() <= (o.now ?? Date.now)()) return undefined; } catch { return undefined; }
    return c;
  };
  let saidPassthrough = false;
  const done = new Promise<TunnelState>((r) => { settle = r; });
  const set = (s: TunnelState) => { state = s; o.onState?.(s); };
  const send = (type: number, stream: number, payload?: Buffer | string | object) => { if (tunnel && !tunnel.destroyed) tunnel.write(encode(type, stream, payload)); };
  const data = (stream: number, b: Buffer) => { for (let i = 0; i < b.length; i += DATA_CHUNK) send(FRAME.DATA, stream, b.subarray(i, i + DATA_CHUNK)); };
  const finish = (why: string) => {
    if (state.kind !== "refused") set({ kind: "closed", why });
    for (const [, s] of streams) { s.req?.destroy(); s.sock?.destroy(); s.ts?.destroy(); s.wire?.destroy(); }
    local.close();
    streams.clear();
    for (const [id] of pushes) dropPush(id, "closed");
    clearInterval(ping); clearInterval(watch);
    settle(state);
  };

  const onRequest = (id: number, f: Frame) => {
    const h = json(f.payload);
    const path = safePath(h?.["path"]);
    const method = String(h?.["method"] ?? "");
    if (!path || !METHOD.test(method)) return send(FRAME.RESET, id);
    if (o.enabled && !o.enabled()) {
      const p = notConnected(acceptOf(h?.["headers"]));
      // #388: marked, so the relay doesn't count it against its allowance for traffic without a session (it sends its own copy).
      send(FRAME.RESPONSE, id, { status: 503, headers: { ...p.headers, [OFF_MARK]: OFF_MARK_VALUE } });
      if (method !== "HEAD") data(id, Buffer.from(p.body));
      send(FRAME.END, id);
      return;
    }
    const headers: Record<string, string | string[]> = { ...(h?.["headers"] as Record<string, string | string[]> | undefined ?? {}), host: o.publicHost };
    delete headers["orcie-client-ip"];
    // A visitor's own Expect would make the listener answer 100 Continue by itself; only the listener's own 100 (a session's)
    // may tell the relay to let a body past its limit.
    delete headers["expect"];
    const ip = clientIp(h?.["ip"]);
    if (ip) headers["orcie-client-ip"] = ip;
    const req = httpRequest({ host: o.target.host, port: o.target.port, method, path, headers, setHost: false }, (res) => {
      const s = streams.get(id);
      if (!s) { res.destroy(); return; }
      s.res = res;
      send(FRAME.RESPONSE, id, { status: res.statusCode, headers: res.headers });
      res.on("data", (c: Buffer) => data(id, c));
      res.on("end", () => { if (streams.delete(id)) send(FRAME.END, id); });
      res.on("error", () => { if (streams.delete(id)) send(FRAME.RESET, id); });
    });
    req.on("continue", () => { if (streams.has(id)) send(FRAME.SESSION, id); });
    req.on("error", () => { if (streams.delete(id)) send(FRAME.RESET, id); });
    streams.set(id, { req });
    // The head goes to the listener at once, not with the first body byte: a body the relay is holding (no budget left for
    // traffic without a session) can then still be let through by the listener's 100 for a session.
    req.flushHeaders();
  };
  const onUpgrade = (id: number, f: Frame) => {
    const h = json(f.payload);
    const path = safePath(h?.["path"]);
    const method = String(h?.["method"] ?? "");
    if (!path || !METHOD.test(method)) return send(FRAME.RESET, id);
    // #388: the same 503 as on the raw-TLS path, marked for the relay (it strips the mark), not a cut.
    if (o.enabled && !o.enabled()) {
      data(id, Buffer.from(OFF_UPGRADE_RESPONSE.replace("\r\n\r\n", `\r\n${OFF_MARK}: ${OFF_MARK_VALUE}\r\n\r\n`)));
      return send(FRAME.END, id);
    }
    const sock = connect(o.target.port, o.target.host);
    streams.set(id, { sock });
    const up: Record<string, unknown> = { ...(h?.["headers"] ?? {}) as Record<string, unknown> };
    delete up["orcie-client-ip"];
    const ip = clientIp(h?.["ip"]);
    if (ip) up["orcie-client-ip"] = ip;
    sock.write(rawHead(method, path, up, o.publicHost));
    sock.on("data", (c: Buffer) => data(id, c));
    sock.on("end", () => { if (streams.delete(id)) send(FRAME.END, id); });
    sock.on("error", () => { if (streams.delete(id)) send(FRAME.RESET, id); });
    sock.on("close", () => { if (streams.delete(id)) send(FRAME.RESET, id); });
  };
  // D97(a): the relay carries a visitor's TLS to this instance unopened. It is ended here, with this instance's own key, then the
  // plain request goes to the public listener as any tunnel request does (Host forced, the address only from the frame).
  const visitorIps = new WeakMap<object, string | undefined>();
  const rightName = (req: IncomingMessage) => {
    const sni = (req.socket as unknown as { servername?: string | false }).servername;
    // One Host, equal to this instance's name and to the hello's; an origin-form target only (no absolute-form, no `//host`).
    return typeof sni === "string" && sni.toLowerCase() === o.publicHost.toLowerCase() && hostCount(req.rawHeaders) === 1 && originForm(req.url)
      && String(req.headers.host ?? "").toLowerCase() === o.publicHost.toLowerCase();
  };
  const served = (req: IncomingMessage, res: ServerResponse) => {
    if (!rightName(req)) { res.writeHead(421, { connection: "close" }).end("misdirected request"); return; } // the hello's name and the Host must be this instance's
    if (o.enabled && !o.enabled()) { const p = notConnected(req.headers["accept-language"]); req.resume(); res.writeHead(503, { ...p.headers, connection: "close" }).end(req.method === "HEAD" ? undefined : p.body); return; }
    const headers: Record<string, string | string[]> = {};
    for (const [k, v] of Object.entries(req.headers)) if (v !== undefined && k !== "orcie-client-ip" && k !== "expect" && k !== "connection") headers[k] = v;
    headers["host"] = o.publicHost;
    const ip = visitorIps.get(req.socket);
    if (ip) headers["orcie-client-ip"] = ip;
    // Traffic without a session: a body past PRE_SESSION_BODY is held until the listener's own 100 (a session's) lets it on; the listener
    // only sends that for a signed-in session, and a visitor's own Expect is never passed. Otherwise the request is refused.
    const bodyLimited = o.limits !== undefined && (req.headers["transfer-encoding"] !== undefined || (req.headers["content-length"] !== undefined && req.headers["content-length"] !== "0"));
    if (bodyLimited) headers["expect"] = "100-continue";
    const isPage = (req.method === "GET" || req.method === "HEAD") && !/^\/api([/?]|$)/.test(req.url ?? "/");
    const up = httpRequest({ host: o.target.host, port: o.target.port, method: req.method, path: req.url, headers, setHost: false }, (r) => {
      // The listener marks a signed-in session's responses; every other response is limited here, and the mark never goes to the visitor.
      const out = { ...r.headers }; const session = out["orcie-auth"] === "session"; delete out["orcie-auth"];
      const lim = o.limits;
      let cap = Infinity;
      if (lim && !session) {
        // A content-hashed shell asset (js, css, fonts) is not a request of its own: a page load pulls a dozen, and counting them
        // put a normal visit over the allowance (#388). Its bytes still count toward the month.
        if (!hashedAsset(req.url ?? "/") && !lim.allowRequest(ip ?? "", isPage ? "page" : "api")) { r.destroy(); up.destroy(); res.writeHead(429, { "content-type": "text/plain", "retry-after": "60", connection: "close" }).end("rate limited"); return; }
        if (!lim.open()) { r.destroy(); up.destroy(); res.writeHead(503, { "content-type": "text/plain", connection: "close" }).end("over this month's budget for visitors without a session"); return; }
        cap = hashedAsset(req.url ?? "/") ? Infinity : lim.responseBytes;
        const cl = Number(out["content-length"]);
        if (Number.isFinite(cl) && cl > cap) { r.destroy(); up.destroy(); res.destroy(); return; }
      }
      res.writeHead(r.statusCode ?? 502, out);
      let sent = 0;
      r.on("data", (c: Buffer) => { sent += c.length; if (!session) lim?.add(c.length); if (sent > cap) { r.destroy(); res.destroy(); return; } res.write(c); });
      r.on("end", () => res.end());
      r.on("error", () => res.destroy());
    });
    up.on("error", () => { if (!res.headersSent) res.writeHead(502).end(); else res.destroy(); });
    res.on("close", () => { if (!res.writableFinished) up.destroy(); });
    if (!bodyLimited) req.pipe(up);
    else {
      let sent = 0, session = false, ended = false; let pending: Buffer[] = []; let timer: NodeJS.Timeout | undefined;
      const refuse = () => { clearTimeout(timer); up.destroy(); req.unpipe(); if (!res.headersSent) res.writeHead(413, { "content-type": "text/plain", connection: "close" }).end("too large without a session"); else res.destroy(); };
      const flush = () => { clearTimeout(timer); for (const c of pending) up.write(c); pending = []; if (ended) up.end(); else req.resume(); };
      up.on("continue", () => { session = true; flush(); });
      req.on("data", (c: Buffer) => {
        if (session || sent + c.length <= PRE_SESSION_BODY) { sent += c.length; up.write(c); return; }
        pending.push(c); req.pause();
        timer ??= setTimeout(refuse, PRE_SESSION_WAIT_MS);
      });
      req.on("end", () => { ended = true; if (pending.length === 0) up.end(); });
      req.on("error", () => up.destroy());
      res.on("close", () => clearTimeout(timer));
    }
  };
  const local = httpServer(served);
  local.on("upgrade", (req: IncomingMessage, sock: Duplex, head: Buffer) => {
    if (!rightName(req)) { sock.end("HTTP/1.1 421 Misdirected Request\r\nconnection: close\r\n\r\n"); return; }
    if (o.enabled && !o.enabled()) { sock.end(OFF_UPGRADE_RESPONSE); return; }
    const ip = visitorIps.get(req.socket);
    // Before the listener's 101 nobody is known to be signed in: every upgrade counts against the address's allowance, as at the relay.
    if (o.limits && !o.limits.allowRequest(ip ?? "", "api")) { sock.end("HTTP/1.1 429 Too Many Requests\r\nretry-after: 60\r\nconnection: close\r\n\r\n"); return; }
    const up: Record<string, unknown> = { ...req.headers }; delete up["orcie-client-ip"];
    if (ip) up["orcie-client-ip"] = ip;
    const t = connect(o.target.port, o.target.host);
    t.on("error", () => sock.destroy()); sock.on("error", () => t.destroy());
    t.write(rawHead(req.method ?? "GET", req.url ?? "/", up, o.publicHost)); if (head.length) t.write(head);
    if (!o.limits) { sock.pipe(t); t.pipe(sock); return; }
    // What the visitor sends before the listener's 101 is at most PRE_SESSION_UPGRADE: nobody is known to be signed in yet.
    let answered = false, pre = 0;
    t.once("data", () => { answered = true; });
    sock.on("data", (c: Buffer) => { if (!answered && (pre += c.length) > PRE_SESSION_UPGRADE) { t.destroy(); sock.destroy(); return; } t.write(c); });
    sock.on("end", () => t.end());
    t.pipe(sock);
  });
  local.on("clientError", (_e, s) => { try { s.destroy(); } catch { /* gone */ } });
  const onOpenTls = (id: number, ip: string | undefined) => {
    o.onOpenTls?.(id, ip);
    const c = activeCert();
    if (!c) return send(FRAME.RESET, id); // no certificate (or it ran out): nothing to serve with
    const wire = new DuplexStream({
      read() { /* fed by DATA frames */ },
      write(chunk: Buffer, _e, cb) { data(id, chunk); cb(); },
      final(cb) { send(FRAME.END, id); cb(); },
      destroy(e, cb) { if (streams.delete(id)) send(FRAME.RESET, id); cb(e); },
    });
    // Each connection builds its context from the certificate as it is now, so a renewal serves new streams and leaves open ones.
    const ts = new TLSSocket(wire, { isServer: true, secureContext: createSecureContext({ cert: c.cert, key: c.key }) });
    visitorIps.set(ts, ip);
    ts.on("error", () => wire.destroy());
    const hs = setTimeout(() => ts.destroy(), 10_000); hs.unref();
    ts.once("secure", () => clearTimeout(hs)); ts.once("close", () => { clearTimeout(hs); wire.destroy(); });
    streams.set(id, { wire, ts });
    local.emit("connection", ts);
  };
  const dropPush = (id: number, why: "reset" | "closed" | "no_done") => {
    const p = pushes.get(id);
    if (!p) return;
    pushes.delete(id);
    clearTimeout(p.timer);
    if (p.phase === "held") o.onPushDropped?.(p.envelope, why);
  };
  const onPush = (id: number, f: Frame) => {
    const envelope = json(f.payload)?.["envelope"];
    if (typeof envelope !== "string" || envelope.length === 0 || pushes.has(id)) return send(FRAME.RESET, id);
    pushes.set(id, { envelope, chunks: [], size: 0, phase: "body" });
  };
  const onPushFrame = (id: number, f: Frame) => {
    const p = pushes.get(id)!;
    if (f.type === FRAME.RESET) return dropPush(id, "reset");
    if (f.type === FRAME.PUSH_DONE && p.phase === "held") {
      pushes.delete(id); clearTimeout(p.timer);
      return o.onPushDelivered?.(p.envelope, Buffer.concat(p.chunks));
    }
    if (p.phase !== "body") return;
    if (f.type === FRAME.DATA) {
      p.size += f.payload.length;
      if (p.size > PUSH_BODY_LIMIT) { pushes.delete(id); return send(FRAME.RESET, id); }
      p.chunks.push(f.payload);
      return;
    }
    if (f.type !== FRAME.END) return;
    p.phase = "asking";
    const body = Buffer.concat(p.chunks);
    p.chunks = [body];
    const answer = (a: unknown) => {
      if (pushes.get(id) !== p) return; // reset or closed while the instance decided
      const v = (a && typeof a === "object" ? a : {}) as Record<string, unknown>;
      if (v["ok"] === true) {
        p.phase = "held";
        p.timer = setTimeout(() => dropPush(id, "no_done"), o.pushDoneMs ?? PUSH_DONE_MS);
        p.timer.unref();
        return send(FRAME.PUSH_ACK, id, { ok: true });
      }
      pushes.delete(id);
      send(FRAME.PUSH_ACK, id, { code: typeof v["code"] === "string" && PUSH_CODE.test(v["code"]) ? v["code"] : "refused" });
    };
    if (!o.onPush) return answer({ code: "no_binding" });
    try { Promise.resolve(o.onPush(p.envelope, body)).then(answer, () => answer({ code: "refused" })); } catch { answer({ code: "refused" }); }
  };
  const onFrame = (f: Frame) => {
    if (f.stream === 0) {
      if (f.type === FRAME.CHALLENGE && state.kind === "connecting") {
        const c = json(f.payload)?.["challenge"];
        if (typeof c !== "string") return tunnel?.destroy();
        saidPassthrough = activeCert() !== undefined;
        return send(FRAME.HELLO, 0, { instance_id: o.instanceId, name: o.name, signature: signWith(o.key, tunnelMessage(c)), ...(saidPassthrough ? { passthrough: true } : {}) });
      }
      if (f.type === FRAME.READY) return set({ kind: "ready" });
      if (f.type === FRAME.NOTICE) {
        const n = json(f.payload) ?? {};
        if (n["kind"] === "refused") set({ kind: "refused", why: String(n["why"] ?? "refused") });
        o.onNotice?.(n);
      }
      return;
    }
    if (state.kind !== "ready") return;
    if (f.type === FRAME.OPEN_TLS) return onOpenTls(f.stream, clientIp(json(f.payload)?.["ip"]));
    if (f.type === FRAME.REQUEST) return onRequest(f.stream, f);
    if (f.type === FRAME.UPGRADE) return onUpgrade(f.stream, f);
    if (f.type === FRAME.PUSH) return onPush(f.stream, f);
    if (pushes.has(f.stream)) return onPushFrame(f.stream, f);
    const s = streams.get(f.stream);
    if (!s) return;
    if (s.wire) {
      if (f.type === FRAME.DATA) s.wire.push(f.payload);
      else if (f.type === FRAME.END) s.wire.push(null);
      else if (f.type === FRAME.RESET) { streams.delete(f.stream); s.wire.destroy(); }
      return;
    }
    if (f.type === FRAME.DATA) { s.req?.write(f.payload); s.sock?.write(f.payload); return; }
    if (f.type === FRAME.END) { s.req?.end(); s.sock?.end(); return; }
    if (f.type === FRAME.RESET) { streams.delete(f.stream); s.req?.destroy(); s.res?.destroy(); s.sock?.destroy(); }
  };

  const mk = secure ? httpsRequest : httpRequest;
  const req = mk({
    host: url.hostname, port: url.port || (secure ? 443 : 80), path: "/tunnel", method: "GET",
    headers: { host: o.tunnelHost ?? url.host, connection: "Upgrade", upgrade: "orcie-tunnel" },
    ...(secure ? { servername: o.tunnelHost ?? url.hostname, ...(o.ca ? { ca: o.ca } : {}) } : {}),
  });
  req.on("upgrade", (_res, sock: Duplex, head: Buffer) => {
    tunnel = sock;
    const dec = new Decoder();
    const push = (c: Buffer) => { let fs: Frame[]; try { fs = dec.push(c); } catch { sock.destroy(); return; } for (const f of fs) onFrame(f); };
    if (head.length) push(head);
    sock.on("data", push);
    sock.on("error", () => {});
    sock.on("close", () => finish("connection_closed"));
  });
  req.on("response", (res) => { res.resume(); set({ kind: "refused", why: `http_${res.statusCode}` }); finish("refused"); });
  req.on("error", (e) => finish(`unreachable: ${(e as NodeJS.ErrnoException).code ?? "error"}`));
  req.end();
  const ping = setInterval(() => send(FRAME.PING, 0, Buffer.alloc(0)), o.pingMs ?? 25_000);
  ping.unref();
  // `passthrough` is said once, at HELLO: when the certificate goes away or runs out, the tunnel closes so the caller reconnects and
  // the next HELLO has none (the relay would otherwise keep carrying raw TLS to an instance that can't serve it).
  const watch = setInterval(() => { if (saidPassthrough && !activeCert()) { set({ kind: "closed", why: "certificate_gone" }); tunnel?.destroy(); } }, o.certCheckMs ?? 5_000);
  watch.unref();
  set(state);
  return { done, close: () => { tunnel?.destroy(); req.destroy(); } };
}
