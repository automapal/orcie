// D136: the home-network listener. One plain-http server per physical private address (never 0.0.0.0), re-read every 30 s, and a
// source check on every connection. Author: automapal-backend-dev-2.
import type { AddressInfo } from "node:net";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as createTlsServer, type Server as TlsServer } from "node:https";
import type { TlsCreds } from "../../domain/lan-tls-creds.js";
import type { Duplex } from "node:stream";
import { diffBinds, hostAllowed, ownAddresses, selectBinds, sourceAllowed, type Ifaces, type LanBind, type LanSkip } from "../../domain/lan-net.js";

export interface LanStatus {
  readonly on: boolean;
  readonly port: number;
  readonly addresses: readonly string[];
  readonly names: readonly string[];
  readonly skipped: ReadonlyArray<{ iface: string; why: string }>;
  readonly dropped: number;
  /** D144: the listeners answer with TLS (a certificate is loaded) and the name they are reached by. */
  readonly tls?: { readonly name: string };
}
export interface LanManagerOptions {
  readonly ifaces: () => Ifaces;
  /** 0: the system picks a free port at the first bind and every later bind reuses it (tests, so no port is probed and raced for). [automapal-orcie-be-2] */
  readonly port: number;
  readonly names?: readonly string[];
  /** The request handler of the one server; `onRequest` runs first and tags the request as a LAN one. */
  readonly handle: (req: IncomingMessage, res: ServerResponse) => void;
  readonly upgrade: (req: IncomingMessage, sock: Duplex, head: Buffer) => void;
  /** `tls` is true for a request that arrived on a TLS listener (D144), which is a different class of listener from the plain one. */
  readonly tag: (req: IncomingMessage, tls: boolean) => void;
  /** D144: the name the certificate is for, and the current key and certificate (undefined: none valid, plain http). */
  readonly tls?: { readonly name: () => string | undefined; readonly creds: () => TlsCreds | undefined };
  readonly keepAlive?: (s: Server) => void;
  readonly refreshMs?: number;
  /** Tests only: replaces the source check (a test can't connect from a second machine). */
  readonly sourceCheck?: typeof sourceAllowed;
  /** Tests only: the address to really listen on for a bind (a test machine has no private address of its own). */
  readonly listenOn?: (b: LanBind) => string;
}
export interface LanManager {
  start(): Promise<void>;
  stop(): Promise<void>;
  status(): LanStatus;
  /** Whether this request's Host is one of the bound addresses (on the address it arrived at) or a configured name. */
  hostOk(req: IncomingMessage): boolean;
  refresh(): Promise<void>;
  /**
   * D144: re-read the certificate. A new certificate for a TLS listener is swapped in without closing a connection; going from plain to
   * TLS or back reopens the listeners (the port does not change).
   */
  reloadTls(): Promise<void>;
  /** Whether the listeners are serving TLS now. */
  tlsOn(): boolean;
}

export function createLanManager(o: LanManagerOptions): LanManager {
  const reqBind = new WeakMap<IncomingMessage, { bind: LanBind; tls: boolean }>();
  const servers = new Map<string, { bind: LanBind; server: Server | TlsServer; tls: boolean }>();
  const tlsName = () => o.tls?.name()?.toLowerCase();
  let skipped: LanSkip[] = [];
  let dropped = 0;
  let on = false;
  let timer: NodeJS.Timeout | undefined;
  let port = o.port;
  const key = (b: LanBind) => `${b.address}/${b.prefix}`;
  const binds = () => [...servers.values()].map((s) => s.bind);
  const own = () => ownAddresses(o.ifaces());

  const open = (bind: LanBind): Promise<void> => new Promise((ok) => {
    const creds = o.tls?.creds();
    const tls = creds !== undefined;
    const onReq = (req: IncomingMessage, res: ServerResponse) => { reqBind.set(req, { bind, tls }); o.tag(req, tls); o.handle(req, res); };
    const server: Server | TlsServer = creds ? createTlsServer({ key: creds.key, cert: creds.cert, minVersion: "TLSv1.2" }, onReq) : createServer(onReq);
    server.on("upgrade", (req, sock, head) => { reqBind.set(req, { bind, tls }); o.tag(req, tls); o.upgrade(req, sock, head); });
    // The source check runs when the connection is made, before a byte is read.
    server.on("connection", (sock) => {
      const r = (o.sourceCheck ?? sourceAllowed)(sock.remoteAddress, bind, own());
      if (!r.ok) { dropped++; sock.destroy(); }
    });
    o.keepAlive?.(server);
    // A handshake that fails (a client that doesn't trust the certificate, a port scan) is that client's problem, not an event.
    server.on("tlsClientError", (_e, sock) => { sock.destroy(); });
    server.once("error", () => { skipped.push({ iface: bind.iface, address: bind.address, why: "bad_address" }); ok(); });
    server.listen(port, o.listenOn ? o.listenOn(bind) : bind.address, () => {
      if (port === 0) port = (server.address() as AddressInfo).port;
      servers.set(key(bind), { bind, server, tls }); ok();
    });
  });
  const close = async (k: string) => {
    const s = servers.get(k); if (!s) return;
    servers.delete(k); s.server.closeAllConnections();
    await new Promise<void>((ok) => s.server.close(() => ok()));
  };
  const refresh = async () => {
    if (!on) return;
    const sel = selectBinds(o.ifaces());
    skipped = sel.skipped;
    const d = diffBinds(binds(), sel.binds);
    for (const b of d.remove) await close(key(b));
    for (const b of d.add) await open(b);
  };
  const reloadTls = async () => {
    if (!on) return;
    const creds = o.tls?.creds();
    const want = creds !== undefined;
    const all = [...servers.entries()];
    if (all.some(([, s]) => s.tls !== want)) {
      // The mode changed: reopen on the same port. Only a change (a certificate that arrived or went bad) gets here.
      for (const [k] of all) await close(k);
      await refresh();
      return;
    }
    if (creds) for (const [, s] of all) (s.server as TlsServer).setSecureContext({ key: creds.key, cert: creds.cert });
  };
  return {
    reloadTls,
    tlsOn: () => [...servers.values()].some((s) => s.tls),
    async start() { on = true; await refresh(); timer = setInterval(() => { void refresh(); }, o.refreshMs ?? 30_000); timer.unref(); },
    async stop() { on = false; if (timer) clearInterval(timer); for (const k of [...servers.keys()]) await close(k); },
    status: () => {
      const tls = [...servers.values()].some((s) => s.tls);
      return { on, port, addresses: binds().map((b) => `${tls ? "https" : "http"}://${b.family === 6 ? `[${b.address}]` : b.address}:${port}`), names: o.names ?? [], skipped: skipped.map((s) => ({ iface: s.iface, why: s.why })), dropped, ...(tls && tlsName() ? { tls: { name: tlsName()! } } : {}) };
    },
    // The address the connection arrived at decides: a Host for another bound address is a different (rebinding) name.
    hostOk(req) {
      // The server the request arrived at decides the address: a Host for another bound address is a rebinding try.
      const mine = reqBind.get(req);
      const hosts = req.rawHeaders.filter((v, i) => i % 2 === 0 && v.toLowerCase() === "host").length;
      if (!mine || hosts !== 1) return false;
      // D144: the certificate's name is https-only. The plain listener never accepts it as a Host (a page loaded over http under that
      // name would be one a rebinding site could script); the TLS one accepts it besides the bound addresses.
      const tn = tlsName();
      const plainNames = (o.names ?? []).filter((n) => n.toLowerCase() !== tn);
      return hostAllowed(req.headers.host, [mine.bind], port, mine.tls && tn ? [tn, ...plainNames] : plainNames);
    },
    refresh,
  };
}
