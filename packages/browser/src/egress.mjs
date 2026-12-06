// The browsers' egress proxy (agent-browser B2, QA on 6709669): the only way out of every browser sidecar. Each sidecar sits on
// an --internal network of its own with this container, so nothing in a sidecar (Chromium, the MCP server, any Node code)
// reaches anything but this proxy, and the proxy reaches only the public internet. Run by the server as its own hardened
// container on the default bridge plus every sidecar's network: `node /app/src/egress.mjs`.
import { chmodSync, rmSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { connect as netConnect, createServer as netServer, isIP } from "node:net";
import { lookup } from "node:dns/promises";

const PORT = 3128;
/** Only the web's ports (QA on f264bfc): no SMTP, SSH or databases on the public internet. Widen with an explicit list. */
export const ALLOWED_PORTS = new Set([80, 443]);
export const portAllowed = (port) => ALLOWED_PORTS.has(port);
/** The 16 bytes of an IPv6 address in any form Node accepts (compressed, expanded, upper case, with a dotted IPv4 tail), or undefined. */
function v6bytes(ip) {
  let x = ip.toLowerCase();
  const zone = x.indexOf("%"); if (zone >= 0) x = x.slice(0, zone);
  const tail = x.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  let words4 = [];
  if (tail) {
    if (isIP(tail[2]) !== 4) return undefined;
    const q = tail[2].split(".").map(Number);
    words4 = [((q[0] << 8) | q[1]).toString(16), ((q[2] << 8) | q[3]).toString(16)];
    x = tail[1] + words4.join(":");
  }
  const halves = x.split("::");
  if (halves.length > 2) return undefined;
  const part = (h) => (h === "" ? [] : h.split(":"));
  const head = part(halves[0]), rest = halves.length === 2 ? part(halves[1]) : [];
  const fill = halves.length === 2 ? 8 - head.length - rest.length : 0;
  if (fill < 0 || (halves.length === 1 && head.length !== 8)) return undefined;
  const words = [...head, ...Array(fill).fill("0"), ...rest];
  if (words.length !== 8 || !words.every((w) => /^[0-9a-f]{1,4}$/.test(w))) return undefined;
  const out = [];
  for (const w of words) { const n = parseInt(w, 16); out.push(n >> 8, n & 255); }
  return out;
}
/** Public IPv4 by its four numbers. */
function public4(q) {
  const [a, b, c] = q;
  return !(a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168) || (a === 192 && b === 0 && (c === 0 || c === 2)) || (a === 192 && b === 88 && c === 99)
    || (a === 198 && (b === 18 || b === 19)) || (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113) || a >= 224);
}
/**
 * Refuses loopback, private (10/8, 172.16/12, 192.168/16), CGNAT and Tailscale (100.64/10), link-local (169.254/16, with the
 * cloud metadata address), IETF and documentation ranges (192.0.0/24, 192.0.2/24, 198.51.100/24, 203.0.113/24), the 6to4
 * relay (192.88.99/24), benchmarking (198.18/15), multicast and reserved ranges (224/3 and up). IPv6 is read as its 16 bytes
 * whatever its spelling (D69: "0:0:0:0:0:0:0:1" or "::ffff:a00:1" got through as text): unspecified and loopback, an embedded
 * IPv4 (mapped ::ffff:0:0/96, compatible ::/96, SIIT ::ffff:0:0:0/96) judged as that IPv4, and refused outright: NAT64
 * (64:ff9b::/96, 64:ff9b:1::/48), discard (100::/64), Teredo (2001::/32), documentation (2001:db8::/32), 6to4 (2002::/16),
 * unique local (fc00::/7), link- and site-local (fe80::/9, fec0::/10) and multicast (ff00::/8). Only global unicast
 * (2000::/3) is public. The name is resolved here and the connection goes to the checked address, so a name that later
 * resolves elsewhere (DNS rebinding) changes nothing.
 */
export function publicAddress(ip) {
  if (typeof ip !== "string") return false;
  const v = isIP(ip);
  if (v === 4) return public4(ip.split(".").map(Number));
  if (v !== 6) return false;
  const b = v6bytes(ip);
  if (!b) return false;
  const zero = (from, to) => b.slice(from, to).every((x) => x === 0);
  if (zero(0, 10) && b[10] === 0xff && b[11] === 0xff) return public4(b.slice(12)); // ::ffff:a.b.c.d
  if (zero(0, 8) && b[8] === 0xff && b[9] === 0xff && zero(10, 12)) return public4(b.slice(12)); // ::ffff:0:a.b.c.d (SIIT)
  if (zero(0, 12)) return false; // ::, ::1 and the old IPv4-compatible ::a.b.c.d: never a real public peer
  if ((b[0] & 0xe0) !== 0x20) return false; // outside 2000::/3: unique local, link- and site-local, multicast, 64:ff9b::, 100::
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0 && b[3] === 0) return false; // Teredo 2001::/32
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return false; // documentation 2001:db8::/32
  if (b[0] === 0x20 && b[1] === 0x02) return false; // 6to4 2002::/16 (embeds any IPv4)
  return true;
}
export async function resolvePublic(host) {
  const h = host.replace(/^\[|\]$/g, "");
  const all = isIP(h) ? [{ address: h }] : await lookup(h, { all: true, verbatim: true });
  // Every answer must be public, so a name with one private record cannot be used to reach it.
  if (!all.length || !all.every((r) => publicAddress(r.address))) return undefined;
  return all[0].address;
}
export const refusals = { count: 0 };

// ---- D69: the proxy hold (QA's five rules) ----
// 1. The server sets the hold here before a password leaves (vault_get waits for this answer, or is refused).
// 2. Setting it cuts every connection already open from that sidecar, so nothing opened before carries on unheld.
// 3. A sidecar is known by its fixed internal address: each sidecar sits alone with this proxy on its own internal network, at
//    an address the server pins (--ip), and it has no capability to change it.
// 4. While held, a request goes through only if its host NAME is the held entry's host (every held entry's, with several);
//    an address literal is refused, and the name is never compared by what it resolves to.
// 5. Every connection is logged, allowed or refused, with the sidecar's address, host and port, never the path or query.
const CTL_SOCK = "/tmp/orcie-egress-ctl.sock";
/** Sidecar address -> held host names. */
export const holds = new Map();
/**
 * Sidecar addresses the server has told the hold to (held or not). Any other source is refused: after a restart of this proxy
 * (which loses `holds`) nothing goes out until the server's next sync, so a hold is never dropped by a crash.
 */
export const told = new Set();
/** Sidecar address -> its open client sockets (tunnels and plain requests). */
const open = new Map();
/** The address a connection comes from, without the IPv4-mapped prefix. */
export const sourceOf = (sock) => String(sock?.remoteAddress ?? "").replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, "");
/** A host name as compared under a hold: lower case, no trailing dot, no IPv6 brackets. */
const hostName = (h) => String(h ?? "").toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
/**
 * Rule 4: the verdict for a request to `host` from `from`, before any port or address check.
 * Vault entries are https only, so while held only a CONNECT to port 443 of a held host passes: a plain http:// request,
 * even to the entry's own host, would carry a posted password unencrypted, so it is refused. Any held host passes (the
 * hold may list more than one).
 */
export function holdVerdict(from, host, { port = 443, tls = true } = {}) {
  if (!told.has(from)) return { allow: false, why: "the browser is starting; try again in a moment" };
  const held = holds.get(from);
  if (!held) return { allow: true };
  const name = hostName(host);
  if (isIP(name)) return { allow: false, why: "a password is in use: only the login's own site, by name" };
  if (!held.includes(name)) return { allow: false, why: "a password is in use: only the login's own site can be reached" };
  return tls && port === 443 ? { allow: true } : { allow: false, why: "a password is in use: only https to the login's own site" };
}
/** Rules 1 and 2: set or lift the hold for one sidecar; setting it cuts its open connections. */
export function setHold(addr, hosts) {
  told.add(addr);
  if (hosts === null) { holds.delete(addr); logHold(addr, null, 0); return { held: false }; }
  holds.set(addr, hosts);
  const cut = [...(open.get(addr) ?? [])];
  for (const s of cut) s.destroy();
  open.get(addr)?.clear();
  logHold(addr, hosts, cut.length);
  return { held: true, cut: true };
}
/** One line per hold change, so a run is provable from the log alone: held (with its hosts and how many sockets it cut) or open. */
export function holdLine(from, hosts, cut) {
  return JSON.stringify({ t: new Date().toISOString(), from, hold: hosts ? "held" : "open", ...(hosts ? { hosts: hosts.map((h) => hostName(h).slice(0, 253)), cut } : {}) });
}
const logHold = (...a) => { try { console.log(holdLine(...a)); } catch { /* never stops the proxy */ } };
/** Rule 5: one line per connection; the path never. */
export function logLine(from, host, port, allowed, why) {
  return JSON.stringify({ t: new Date().toISOString(), from, host: hostName(host).slice(0, 253), port, allowed, ...(why ? { why } : {}) });
}
const log = (...a) => { try { console.log(logLine(...a)); } catch { /* never stops the proxy */ } };
export const track = (sock) => {
  const from = sourceOf(sock);
  if (!open.has(from)) open.set(from, new Set());
  open.get(from).add(sock);
  sock.once("close", () => { open.get(from)?.delete(sock); if (open.get(from)?.size === 0) open.delete(from); });
  return from;
};
const ADDR = /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/;
/** A control command from the server (`docker exec ... node /app/src/ctl.mjs egress`): hold, unhold or state. */
export function egressCommand(c) {
  const addr = typeof c?.addr === "string" && ADDR.test(c.addr) && isIP(c.addr) === 4 ? c.addr : undefined;
  if (c?.cmd === "state") return { holds: [...holds.keys()], told: [...told] };
  if (!addr) return { error: "bad addr" };
  if (c.cmd === "unhold") return setHold(addr, null);
  if (c.cmd === "hold") {
    const hosts = Array.isArray(c.hosts) && c.hosts.length >= 1 && c.hosts.length <= 8 && c.hosts.every((h) => typeof h === "string" && /^[a-z0-9.-]{1,253}$/.test(h) && !isIP(h)) ? c.hosts : undefined;
    return hosts ? setHold(addr, hosts) : { error: "bad hosts" };
  }
  return { error: "unknown command" };
}
function startControl() {
  rmSync(CTL_SOCK, { force: true });
  const srv = netServer((sock) => {
    let buf = "";
    sock.on("data", (d) => {
      buf += d; if (buf.length > 16 * 1024) return sock.destroy();
      const nl = buf.indexOf("\n"); if (nl < 0) return;
      let out; try { out = egressCommand(JSON.parse(buf.slice(0, nl))); } catch { out = { error: "bad command" }; }
      sock.end(`${JSON.stringify(out)}\n`);
    });
    sock.on("error", () => {});
  });
  srv.listen(CTL_SOCK, () => chmodSync(CTL_SOCK, 0o600));
}

/** The proxy itself; the resolver and the upstream openers can be stood in by a test. */
export function createEgress({ resolve = resolvePublic, request = httpRequest, connect = netConnect } = {}) {
  const deny = (sock, why) => { refusals.count++; sock.end(`HTTP/1.1 403 Forbidden\r\ncontent-type: text/plain\r\nconnection: close\r\n\r\nOrcie: ${why}\n`); };
  const srv = createServer(async (req, res) => {
    // Plain http:// through the proxy.
    const from = track(req.socket);
    let u; try { u = new URL(req.url ?? ""); } catch { res.writeHead(400); return res.end(); }
    if (u.protocol !== "http:") { res.writeHead(400); return res.end(); }
    const port = Number(u.port || 80);
    const hv = holdVerdict(from, u.hostname, { port, tls: false });
    if (!hv.allow) { refusals.count++; log(from, u.hostname, port, false, "held"); res.writeHead(403, { "content-type": "text/plain", connection: "close" }); return res.end(`Orcie: ${hv.why}\n`); }
    if (!portAllowed(port)) { refusals.count++; log(from, u.hostname, port, false, "port"); res.writeHead(403, { "content-type": "text/plain" }); return res.end("Orcie: this browser can only open web ports (80 and 443)\n"); }
    let ip; try { ip = await resolve(u.hostname); } catch { ip = undefined; }
    if (!ip) { refusals.count++; log(from, u.hostname, port, false, "address"); res.writeHead(403, { "content-type": "text/plain" }); return res.end("Orcie: this browser can only open public internet addresses\n"); }
    // A hold set while the name was being resolved: checked again, as for CONNECT (setting it cut this socket, so nothing is sent).
    const again = holdVerdict(from, u.hostname, { port, tls: false });
    if (!again.allow || req.socket.destroyed) { refusals.count++; log(from, u.hostname, port, false, "held"); if (req.socket.destroyed) return; res.writeHead(403, { "content-type": "text/plain", connection: "close" }); return res.end(`Orcie: ${again.why}\n`); }
    log(from, u.hostname, port, true);
    const headers = { ...req.headers }; delete headers["proxy-connection"]; delete headers["proxy-authorization"];
    const up = request({ host: ip, port: Number(u.port || 80), method: req.method, path: u.pathname + u.search, headers, setHost: false }, (r) => { res.writeHead(r.statusCode ?? 502, r.headers); r.pipe(res); });
    up.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    req.pipe(up);
  });
  // https:// and anything else: CONNECT host:port.
  srv.on("connect", async (req, sock, head) => {
    sock.on("error", () => {});
    const from = track(sock);
    const m = /^(\[[0-9a-fA-F:.]+\]|[^:\s]+):(\d{1,5})$/.exec(req.url ?? "");
    if (!m) { log(from, "", 0, false, "bad request"); return deny(sock, "bad request"); }
    const port = Number(m[2]);
    const hv = holdVerdict(from, m[1], { port });
    if (!hv.allow) { log(from, m[1], port, false, "held"); return deny(sock, hv.why); }
    if (!portAllowed(port)) { log(from, m[1], port, false, "port"); return deny(sock, "this browser can only open web ports (80 and 443)"); }
    let ip; try { ip = await resolve(m[1]); } catch { ip = undefined; }
    if (!ip) { log(from, m[1], port, false, "address"); return deny(sock, "this browser can only open public internet addresses"); }
    // A hold set while the name was being resolved: checked again, so nothing slips through between rule 2 and rule 4.
    if (!holdVerdict(from, m[1], { port }).allow || sock.destroyed) { log(from, m[1], port, false, "held"); return sock.destroyed ? undefined : deny(sock, "a password is in use"); }
    log(from, m[1], port, true);
    const up = connect({ host: ip, port: Number(m[2]) }, () => { sock.write("HTTP/1.1 200 Connection established\r\n\r\n"); if (head?.length) up.write(head); up.pipe(sock); sock.pipe(up); });
    up.on("error", () => sock.destroy());
    sock.on("close", () => up.destroy());
  });
  return srv;
}

export function startEgress(host = "0.0.0.0") {
  createEgress().listen(PORT, host);
  startControl();
}


if (process.argv[1]?.endsWith("egress.mjs")) startEgress();
