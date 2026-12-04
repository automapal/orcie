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
/**
 * Refuses loopback, private (10/8, 172.16/12, 192.168/16), CGNAT and Tailscale (100.64/10), link-local (169.254/16, with the
 * cloud metadata address), multicast and reserved ranges, and their IPv6 forms. The name is resolved here and the connection
 * goes to the checked address, so a name that later resolves elsewhere (DNS rebinding) changes nothing.
 */
export function publicAddress(ip) {
  const v = isIP(ip);
  if (v === 4) {
    const [a, b] = ip.split(".").map(Number);
    return !(a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224);
  }
  if (v === 6) {
    const x = ip.toLowerCase();
    const mapped = x.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return publicAddress(mapped[1]);
    return !(x === "::" || x === "::1" || /^f[cd]/.test(x) || /^fe[89ab]/.test(x) || /^ff/.test(x) || x.startsWith("64:ff9b:") || x.startsWith("2001:db8:"));
  }
  return false;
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
