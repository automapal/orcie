// C1 relay (cloud-connect.md, "C1 interface"). One listener: the tunnel endpoint on `tunnelHost` (instances connect out to it
// and prove they hold their name's key), and every `{name}.orcie.automapal.com` request routed down that name's tunnel.
// It ends TLS itself (certificate and key read from files, reloaded when they change); no instance ever opens a port.
import { randomBytes } from "node:crypto";
import { readFileSync, unwatchFile, watchFile } from "node:fs";
import { createServer as httpServer, type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as httpsServer } from "node:https";
import type { Duplex } from "node:stream";
import { checkName, NAME_DOMAIN } from "@orcie/contract";
import { DATA_CHUNK, Decoder, encode, FRAME, json, type Frame } from "./frames.js";
import { errorPage, nameOfHost, type RelayError } from "./host.js";
import { hashedAsset, type TrafficCap } from "./cap.js";
import type { Lookups } from "./lookup.js";
import { rawOf, tunnelMessage, verifyWith } from "./proof.js";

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
}

/** Hop-by-hop headers (RFC 9110 7.6.1) and the relay's own: never passed on either way. */
const HOP = new Set(["connection", "keep-alive", "proxy-connection", "proxy-authenticate", "proxy-authorization", "te", "trailer", "transfer-encoding", "upgrade", "orcie-auth", "orcie-client-ip"]);
const pass = (h: IncomingHttpHeaders | Record<string, unknown>): Record<string, string | string[]> => {
  const out: Record<string, string | string[]> = {};
  for (const [k, v] of Object.entries(h)) {
    const key = k.toLowerCase();
    if (HOP.has(key) || v === undefined) continue;
    if (typeof v === "string" || (Array.isArray(v) && v.every((x) => typeof x === "string"))) out[key] = v as string | string[];
  }
  return out;
};
const hostCount = (raw: string[]) => raw.filter((_, i) => i % 2 === 0 && raw[i]!.toLowerCase() === "host").length;

type HttpStream = { kind: "http"; res: ServerResponse; ip: string; path: string; session?: boolean; reqBytes: number; sent: number; limit: number };
type UpStream = { kind: "up"; sock: Duplex; head: Buffer | undefined };
type Stream = HttpStream | UpStream;

class Tunnel {
  readonly streams = new Map<number, Stream>();
  private next = 1;
  name = ""; instanceId = ""; key = ""; ready = false;
  constructor(readonly sock: Duplex, readonly challenge: string) {}
  send(type: number, stream: number, payload?: Buffer | string | object) { if (!this.sock.destroyed) this.sock.write(encode(type, stream, payload)); }
  data(stream: number, b: Buffer) { for (let i = 0; i < b.length; i += DATA_CHUNK) this.send(FRAME.DATA, stream, b.subarray(i, i + DATA_CHUNK)); }
  open(s: Stream): number { const id = this.next; this.next += 2; this.streams.set(id, s); return id; }
}

export interface Relay {
  readonly server: Server;
  close(): void;
  tunnels(): string[];
  /** The 80% warning, down the tunnel(s) it concerns: "global" for every tunnel, or one name. */
  notice(scope: string, pct: number): void;
}

export function createRelay(o: RelayOptions): Relay {
  const domain = o.domain ?? NAME_DOMAIN;
  const log = o.log ?? ((l) => console.log(JSON.stringify({ t: new Date().toISOString(), ...l })));
  const tunnels = new Map<string, Tunnel>();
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
  async function route(host: unknown, rawHeaders: string[]): Promise<{ t: Tunnel; name: string } | RelayError> {
    const name = hostCount(rawHeaders) === 1 ? nameOfHost(host, domain) : undefined;
    if (!name) return "bad_host";
    const l = await o.lookups.get(name);
    if (l.kind === "unreachable") return "cloud_unreachable";
    if (l.kind === "unknown") { closeTunnel(name, "name_unknown"); return "name_unknown"; }
    // The cap before the tunnel: reaching it closes the tunnel, and the visitor should see why.
    if (!o.cap.open(name)) return "cap_reached";
    const t = tunnels.get(name);
    if (!t) return "instance_offline";
    if (t.instanceId !== l.rec.instanceId || t.key !== rawOf(l.rec.publicKey)) { closeTunnel(name, "key_changed"); return "instance_offline"; }
    return { t, name };
  }

  async function onRequest(req: IncomingMessage, res: ServerResponse) {
    const r = await route(req.headers.host, req.rawHeaders);
    if (typeof r === "string") { req.resume(); return page(res, r); }
    const { t } = r;
    const path = req.url ?? "/";
    const s: HttpStream = { kind: "http", res, ip: req.socket.remoteAddress ?? "", path, reqBytes: 0, sent: 0, limit: Infinity };
    const id = t.open(s);
    // The visitor's address goes in the frame, never as a header the visitor could have set (pass() drops orcie-client-ip).
    t.send(FRAME.REQUEST, id, { method: req.method, path, headers: pass(req.headers), ip: s.ip });
    req.on("data", (c: Buffer) => { s.reqBytes += c.length; t.data(id, c); });
    req.on("end", () => t.send(FRAME.END, id));
    res.on("close", () => { if (t.streams.delete(id) && !res.writableFinished) t.send(FRAME.RESET, id); });
  }

  function onHttpFrame(t: Tunnel, f: Frame, s: HttpStream) {
    const { res } = s;
    if (f.type === FRAME.RESPONSE) {
      const h = json(f.payload);
      const status = Number(h?.["status"]);
      if (!h || !Number.isInteger(status) || status < 200 || status > 599) { t.streams.delete(f.stream); t.send(FRAME.RESET, f.stream); return page(res, "instance_offline"); }
      const headers = (typeof h["headers"] === "object" && h["headers"] !== null ? h["headers"] : {}) as Record<string, unknown>;
      // The instance marks a signed-in session's responses; the relay limits every response without it, and strips the mark.
      s.session = headers["orcie-auth"] === "session";
      if (!s.session) {
        const refuse = !o.cap.allowUnauthRequest(s.ip) ? "rate_limited" : !o.cap.openUnauth(t.name) ? "cap_reached" : undefined;
        if (refuse) { t.streams.delete(f.stream); t.send(FRAME.RESET, f.stream); return page(res, refuse); }
        s.limit = hashedAsset(s.path) ? Infinity : o.cap.cfg.unauthResponseBytes;
        const cl = Number(headers["content-length"]);
        if (Number.isFinite(cl) && cl > s.limit) { t.streams.delete(f.stream); t.send(FRAME.RESET, f.stream); res.destroy(); return; }
      }
      o.cap.add(t.name, s.reqBytes, s.session); afterCount(t.name);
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
    const r = await route(req.headers.host, req.rawHeaders);
    if (typeof r === "string") return rawPage(sock, r);
    const { t } = r;
    const s: UpStream = { kind: "up", sock, head: Buffer.alloc(0) };
    const id = t.open(s);
    // The whole request goes down as it came (an upgrade needs its Connection and Upgrade headers), minus the relay's own mark.
    const headers: Record<string, string | string[]> = {};
    for (const [k, v] of Object.entries(req.headers)) if (k !== "orcie-auth" && k !== "orcie-client-ip" && v !== undefined) headers[k] = v as string | string[];
    t.send(FRAME.UPGRADE, id, { method: req.method, path: req.url ?? "/", headers, ip: req.socket.remoteAddress ?? "" });
    if (head.length) t.data(id, head);
    sock.on("data", (c: Buffer) => { o.cap.add(t.name, c.length, true); t.data(id, c); });
    sock.on("close", () => { if (t.streams.delete(id)) t.send(FRAME.RESET, id); });
  }

  function onUpFrame(t: Tunnel, f: Frame, s: UpStream) {
    if (f.type === FRAME.DATA) {
      o.cap.add(t.name, f.payload.length, true); afterCount(t.name);
      if (s.head === undefined) { s.sock.write(f.payload); return; }
      // The instance's response head: only a 101 for a signed-in session goes through (no unauthenticated WebSockets), mark stripped.
      s.head = Buffer.concat([s.head, f.payload]);
      const end = s.head.indexOf("\r\n\r\n");
      if (end < 0) { if (s.head.length > 16 * 1024) { t.streams.delete(f.stream); t.send(FRAME.RESET, f.stream); s.sock.destroy(); } return; }
      const lines = s.head.subarray(0, end).toString("latin1").split("\r\n");
      const rest = s.head.subarray(end + 4);
      const session = lines.some((l) => /^orcie-auth:\s*session\s*$/i.test(l));
      if (!/^HTTP\/1\.1 101 /.test(lines[0] ?? "") || !session) {
        if (!/^HTTP\/1\.1 101 /.test(lines[0] ?? "")) s.sock.write(s.head); // a refusal from the instance goes back as it is
        t.streams.delete(f.stream); t.send(FRAME.RESET, f.stream); s.sock.end(); return;
      }
      s.head = undefined;
      s.sock.write(`${lines.filter((l) => !/^orcie-auth:/i.test(l)).join("\r\n")}\r\n\r\n`);
      if (rest.length) s.sock.write(rest);
      return;
    }
    if (f.type === FRAME.END || f.type === FRAME.RESET) { t.streams.delete(f.stream); s.sock.end(); }
  }

  function onTunnel(req: IncomingMessage, sock: Duplex) {
    sock.on("error", () => {});
    if (req.url !== "/tunnel" || String(req.headers.upgrade ?? "").toLowerCase() !== "orcie-tunnel") { sock.end("HTTP/1.1 404 Not Found\r\nconnection: close\r\n\r\n"); return; }
    sock.write("HTTP/1.1 101 Switching Protocols\r\nupgrade: orcie-tunnel\r\nconnection: Upgrade\r\n\r\n");
    const t = new Tunnel(sock, randomBytes(32).toString("base64url"));
    const dec = new Decoder();
    const timer = setTimeout(() => { if (!t.ready) sock.destroy(); }, o.handshakeMs ?? 10_000);
    t.send(FRAME.CHALLENGE, 0, { challenge: t.challenge });
    sock.on("data", (c: Buffer) => {
      let frames: Frame[];
      try { frames = dec.push(c); } catch { sock.destroy(); return; }
      for (const f of frames) void onTunnelFrame(t, f, timer);
    });
    sock.on("close", () => {
      clearTimeout(timer);
      if (t.ready && tunnels.get(t.name) === t) { tunnels.delete(t.name); log({ ev: "tunnel_gone", name: t.name }); }
      for (const [, s] of t.streams) { if (s.kind === "http") { if (!s.res.headersSent) page(s.res, "instance_offline"); else s.res.destroy(); } else s.sock.destroy(); }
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
      const l = await o.lookups.get(name);
      if (l.kind === "unreachable") return no("cloud_unreachable");
      if (l.kind === "unknown") return no("name_unknown");
      // A claim stored at the cloud is not enough: the instance proves it holds that exact key, over this connection's challenge.
      if (l.rec.instanceId !== instanceId || !verifyWith(l.rec.publicKey, tunnelMessage(t.challenge), h?.["signature"])) return no("bad_proof");
      if (!o.cap.open(name)) return no("cap_reached");
      clearTimeout(timer);
      Object.assign(t, { instanceId, key: rawOf(l.rec.publicKey), ready: true });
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
    if (s.kind === "http") onHttpFrame(t, f, s); else onUpFrame(t, f, s);
  }

  const handler = (req: IncomingMessage, res: ServerResponse) => { void onRequest(req, res).catch(() => page(res, "instance_offline")); };
  const readTls = () => ({ cert: readFileSync(o.tls!.certFile), key: readFileSync(o.tls!.keyFile) });
  const server: Server = o.tls ? httpsServer(readTls(), handler) : httpServer(handler);
  server.on("upgrade", (req: IncomingMessage, sock: Duplex, head: Buffer) => {
    const host = String(req.headers.host ?? "");
    if (host === o.tunnelHost && hostCount(req.rawHeaders) === 1) return onTunnel(req, sock);
    void onNameUpgrade(req, sock, head).catch(() => sock.destroy());
  });
  // The certificate and key are reloaded when either file changes (the wildcard is renewed in place).
  if (o.tls) {
    const reload = () => { try { (server as unknown as { setSecureContext(c: object): void }).setSecureContext(readTls()); log({ ev: "tls_reloaded" }); } catch { log({ ev: "tls_reload_failed" }); } };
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
    tunnels: () => [...tunnels.keys()],
    notice(scope, pct) {
      const msg = { kind: "traffic_warning", scope: scope === "global" ? "global" : "name", pct };
      for (const [n, t] of tunnels) if (scope === "global" || scope === n) t.send(FRAME.NOTICE, 0, msg);
    },
    close() {
      clearInterval(recheck);
      if (o.tls) { unwatchFile(o.tls.certFile); unwatchFile(o.tls.keyFile); }
      for (const n of [...tunnels.keys()]) closeTunnel(n, "relay_stopping");
      server.close();
    },
  };
}
