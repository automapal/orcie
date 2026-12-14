// C1, the instance's side of the tunnel. It connects out to the relay, proves it holds the name's key over the relay's
// challenge, then carries each stream to the instance's own public listener (L2.5 public mode) with Host set to the public name,
// so the listener's own checks (Host, __Host- cookies, 2FA, member approval) decide who gets in. Nothing listens on a public port.
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { connect, isIP, type Socket } from "node:net";
import type { KeyObject } from "node:crypto";
import type { Duplex } from "node:stream";
import { DATA_CHUNK, Decoder, encode, FRAME, json, type Frame } from "./frames.js";
import { signWith, tunnelMessage } from "./proof.js";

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
  readonly onOpenTls?: (stream: number, ip: string | undefined) => void;
}
export type TunnelState = { kind: "connecting" } | { kind: "ready" } | { kind: "refused"; why: string } | { kind: "closed"; why: string };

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
  const streams = new Map<number, { req?: ReturnType<typeof httpRequest>; sock?: Socket; res?: IncomingMessage }>();
  let tunnel: Duplex | undefined;
  let state: TunnelState = { kind: "connecting" };
  let settle: (s: TunnelState) => void = () => {};
  const done = new Promise<TunnelState>((r) => { settle = r; });
  const set = (s: TunnelState) => { state = s; o.onState?.(s); };
  const send = (type: number, stream: number, payload?: Buffer | string | object) => { if (tunnel && !tunnel.destroyed) tunnel.write(encode(type, stream, payload)); };
  const data = (stream: number, b: Buffer) => { for (let i = 0; i < b.length; i += DATA_CHUNK) send(FRAME.DATA, stream, b.subarray(i, i + DATA_CHUNK)); };
  const finish = (why: string) => {
    if (state.kind !== "refused") set({ kind: "closed", why });
    for (const [, s] of streams) { s.req?.destroy(); s.sock?.destroy(); }
    streams.clear();
    clearInterval(ping);
    settle(state);
  };

  const onRequest = (id: number, f: Frame) => {
    const h = json(f.payload);
    const path = safePath(h?.["path"]);
    const method = String(h?.["method"] ?? "");
    if (!path || !METHOD.test(method)) return send(FRAME.RESET, id);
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
  const onFrame = (f: Frame) => {
    if (f.stream === 0) {
      if (f.type === FRAME.CHALLENGE && state.kind === "connecting") {
        const c = json(f.payload)?.["challenge"];
        if (typeof c !== "string") return tunnel?.destroy();
        return send(FRAME.HELLO, 0, { instance_id: o.instanceId, name: o.name, signature: signWith(o.key, tunnelMessage(c)), ...(o.passthrough?.() ? { passthrough: true } : {}) });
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
    // Raw TLS streams are carried from the next piece on; the relay only sends OPEN_TLS to a name that said `passthrough`.
    if (f.type === FRAME.OPEN_TLS) { o.onOpenTls?.(f.stream, clientIp(json(f.payload)?.["ip"])); return send(FRAME.RESET, f.stream); }
    if (f.type === FRAME.REQUEST) return onRequest(f.stream, f);
    if (f.type === FRAME.UPGRADE) return onUpgrade(f.stream, f);
    const s = streams.get(f.stream);
    if (!s) return;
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
  set(state);
  return { done, close: () => { tunnel?.destroy(); req.destroy(); } };
}
