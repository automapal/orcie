// D80: open an upgraded stream to another Orcie's name through the relay. The outer layer is the relay's (https to
// `<name>.user.orcie.automapal.com` in production; plain http to a test relay), the inner mutual TLS is the caller's.
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { Duplex } from "node:stream";
import { NAME_DOMAIN, PEER_RELAY_AUTH_HEADER, PEER_RELAY_PATH, PEER_RELAY_UPGRADE, PEER_LIMITS } from "@orcie/contract";

export function openPeerRelay(relay: { readonly url: string; readonly ca?: string | Buffer }, name: string, auth: string, nameDomain: string = NAME_DOMAIN): Promise<Duplex | undefined> {
  let base: URL;
  try { base = new URL(relay.url); } catch { return Promise.resolve(undefined); }
  const host = `${name}.${nameDomain}`;
  const tlsOuter = base.protocol === "https:";
  return new Promise((resolve) => {
    let done = false;
    const finish = (v: Duplex | undefined) => { if (!done) { done = true; clearTimeout(timer); resolve(v); } else v?.destroy(); };
    const headers = { host, connection: "Upgrade", upgrade: PEER_RELAY_UPGRADE, [PEER_RELAY_AUTH_HEADER]: auth };
    const o = { host: base.hostname, port: base.port ? Number(base.port) : tlsOuter ? 443 : 80, method: "GET", path: PEER_RELAY_PATH, headers, setHost: false,
      ...(tlsOuter ? { servername: host, ...(relay.ca ? { ca: relay.ca } : {}) } : {}) };
    const req = tlsOuter ? httpsRequest(o) : httpRequest(o);
    const timer = setTimeout(() => { req.destroy(); finish(undefined); }, PEER_LIMITS.handshakeMs);
    req.on("upgrade", (res, sock: Duplex, head: Buffer) => {
      if (res.statusCode !== 101 || String(res.headers.upgrade ?? "").toLowerCase() !== PEER_RELAY_UPGRADE) { sock.destroy(); finish(undefined); return; }
      if (head.length) sock.unshift(head);
      finish(sock);
    });
    req.on("response", (res) => { res.resume(); finish(undefined); });
    req.on("error", () => finish(undefined));
    req.end();
  });
}
