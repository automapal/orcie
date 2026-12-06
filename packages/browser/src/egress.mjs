// The browsers' egress proxy (agent-browser B2, QA on 6709669): the only way out of every browser sidecar. Each sidecar sits on
// an --internal network of its own with this container, so nothing in a sidecar (Chromium, the MCP server, any Node code)
// reaches anything but this proxy, and the proxy reaches only the public internet. Run by the server as its own hardened
// container on the default bridge plus every sidecar's network: `node /app/src/egress.mjs`.
import { createServer, request as httpRequest } from "node:http";
import { connect as netConnect, isIP } from "node:net";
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
export function startEgress(host = "0.0.0.0") {
  const deny = (sock, why) => { refusals.count++; sock.end(`HTTP/1.1 403 Forbidden\r\ncontent-type: text/plain\r\nconnection: close\r\n\r\nOrcie: ${why}\n`); };
  const srv = createServer(async (req, res) => {
    // Plain http:// through the proxy.
    let u; try { u = new URL(req.url ?? ""); } catch { res.writeHead(400); return res.end(); }
    if (u.protocol !== "http:") { res.writeHead(400); return res.end(); }
    if (!portAllowed(Number(u.port || 80))) { refusals.count++; res.writeHead(403, { "content-type": "text/plain" }); return res.end("Orcie: this browser can only open web ports (80 and 443)\n"); }
    let ip; try { ip = await resolvePublic(u.hostname); } catch { ip = undefined; }
    if (!ip) { refusals.count++; res.writeHead(403, { "content-type": "text/plain" }); return res.end("Orcie: this browser can only open public internet addresses\n"); }
    const headers = { ...req.headers }; delete headers["proxy-connection"]; delete headers["proxy-authorization"];
    const up = httpRequest({ host: ip, port: Number(u.port || 80), method: req.method, path: u.pathname + u.search, headers, setHost: false }, (r) => { res.writeHead(r.statusCode ?? 502, r.headers); r.pipe(res); });
    up.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    req.pipe(up);
  });
  // https:// and anything else: CONNECT host:port.
  srv.on("connect", async (req, sock, head) => {
    sock.on("error", () => {});
    const m = /^(\[[0-9a-fA-F:.]+\]|[^:\s]+):(\d{1,5})$/.exec(req.url ?? "");
    if (!m) return deny(sock, "bad request");
    if (!portAllowed(Number(m[2]))) return deny(sock, "this browser can only open web ports (80 and 443)");
    let ip; try { ip = await resolvePublic(m[1]); } catch { ip = undefined; }
    if (!ip) return deny(sock, "this browser can only open public internet addresses");
    const up = netConnect({ host: ip, port: Number(m[2]) }, () => { sock.write("HTTP/1.1 200 Connection established\r\n\r\n"); if (head?.length) up.write(head); up.pipe(sock); sock.pipe(up); });
    up.on("error", () => sock.destroy());
    sock.on("close", () => up.destroy());
  });
  srv.listen(PORT, host);
}


if (process.argv[1]?.endsWith("egress.mjs")) startEgress();
