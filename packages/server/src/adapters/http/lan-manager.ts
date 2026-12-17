// D136: the home-network listener. One plain-http server per physical private address (never 0.0.0.0), re-read every 30 s, and a
// source check on every connection. Author: automapal-backend-dev-2.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import { diffBinds, hostAllowed, ownAddresses, selectBinds, sourceAllowed, type Ifaces, type LanBind, type LanSkip } from "../../domain/lan-net.js";

export interface LanStatus {
  readonly on: boolean;
  readonly port: number;
  readonly addresses: readonly string[];
  readonly names: readonly string[];
  readonly skipped: ReadonlyArray<{ iface: string; why: string }>;
  readonly dropped: number;
}
export interface LanManagerOptions {
  readonly ifaces: () => Ifaces;
  readonly port: number;
  readonly names?: readonly string[];
  /** The request handler of the one server; `onRequest` runs first and tags the request as a LAN one. */
  readonly handle: (req: IncomingMessage, res: ServerResponse) => void;
  readonly upgrade: (req: IncomingMessage, sock: Duplex, head: Buffer) => void;
  readonly tag: (req: IncomingMessage) => void;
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
}

export function createLanManager(o: LanManagerOptions): LanManager {
  const reqBind = new WeakMap<IncomingMessage, LanBind>();
  const servers = new Map<string, { bind: LanBind; server: Server }>();
  let skipped: LanSkip[] = [];
  let dropped = 0;
  let on = false;
  let timer: NodeJS.Timeout | undefined;
  const key = (b: LanBind) => `${b.address}/${b.prefix}`;
  const binds = () => [...servers.values()].map((s) => s.bind);
  const own = () => ownAddresses(o.ifaces());

  const open = (bind: LanBind): Promise<void> => new Promise((ok) => {
    const server = createServer((req, res) => { reqBind.set(req, bind); o.tag(req); o.handle(req, res); });
    server.on("upgrade", (req, sock, head) => { reqBind.set(req, bind); o.tag(req); o.upgrade(req, sock, head); });
    // The source check runs when the connection is made, before a byte is read.
    server.on("connection", (sock) => {
      const r = (o.sourceCheck ?? sourceAllowed)(sock.remoteAddress, bind, own());
      if (!r.ok) { dropped++; sock.destroy(); }
    });
    o.keepAlive?.(server);
    server.once("error", () => { skipped.push({ iface: bind.iface, address: bind.address, why: "bad_address" }); ok(); });
    server.listen(o.port, o.listenOn ? o.listenOn(bind) : bind.address, () => { servers.set(key(bind), { bind, server }); ok(); });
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
  return {
    async start() { on = true; await refresh(); timer = setInterval(() => { void refresh(); }, o.refreshMs ?? 30_000); timer.unref(); },
    async stop() { on = false; if (timer) clearInterval(timer); for (const k of [...servers.keys()]) await close(k); },
    status: () => ({ on, port: o.port, addresses: binds().map((b) => `http://${b.family === 6 ? `[${b.address}]` : b.address}:${o.port}`), names: o.names ?? [], skipped: skipped.map((s) => ({ iface: s.iface, why: s.why })), dropped }),
    // The address the connection arrived at decides: a Host for another bound address is a different (rebinding) name.
    hostOk(req) {
      // The server the request arrived at decides the address: a Host for another bound address is a rebinding try.
      const mine = reqBind.get(req);
      const hosts = req.rawHeaders.filter((v, i) => i % 2 === 0 && v.toLowerCase() === "host").length;
      return !!mine && hosts === 1 && hostAllowed(req.headers.host, [mine], o.port, o.names ?? []);
    },
    refresh,
  };
}
