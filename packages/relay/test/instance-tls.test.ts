// D97(a) slice 2, piece 2: the instance ends the visitor's TLS itself, with its own certificate, behind the relay's raw carry.
// Real relay (TLS front), real tunnel client, throwaway CA. Author: automapal-backend-dev-2.
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as httpServer, type IncomingHttpHeaders, type Server as HttpServer } from "node:http";
import { request as httpsRequest } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect as tlsConnect, type TLSSocket } from "node:tls";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TrafficCap } from "../src/cap.js";
import { openTunnel } from "../src/client.js";
import { createRelay, type Relay } from "../src/relay.js";

let hasOpenssl = true;
try { execFileSync("openssl", ["version"]); } catch { hasOpenssl = false; }
const DOMAIN = "orcie.automapal.com";
const TUNNEL_HOST = `relay.${DOMAIN}`;
const NAME = "ann";
const HOST = `${NAME}.${DOMAIN}`;
const key = generateKeyPairSync("ed25519");

describe.skipIf(!hasOpenssl)("the instance ends the visitor's TLS with its own certificate", () => {
  let dir: string, ca: Buffer, relay: Relay, relayPort: number, target: HttpServer, close: () => void;
  let current: { cert: string; key: string };
  const seen: Array<{ host?: string; ip?: string; headers: IncomingHttpHeaders }> = [];
  const states: string[] = [];
  const ssl = (...a: string[]) => execFileSync("openssl", a, { cwd: dir, stdio: "pipe" });
  const leaf = (out: string, serial: string, sans: string[]) => {
    ssl("req", "-newkey", "rsa:2048", "-nodes", "-keyout", `${out}.key`, "-subj", `/CN=${sans[0]}`, "-out", `${out}.csr`);
    writeFileSync(join(dir, `${out}.cnf`), `subjectAltName=${sans.map((x) => `DNS:${x}`).join(",")}\n`);
    ssl("x509", "-req", "-in", `${out}.csr`, "-CA", "ca.pem", "-CAkey", "ca.key", "-set_serial", serial, "-days", "2", "-extfile", `${out}.cnf`, "-out", `${out}.pem`);
    return { cert: readFileSync(join(dir, `${out}.pem`), "utf8"), key: readFileSync(join(dir, `${out}.key`), "utf8") };
  };

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "relay-inst-"));
    ssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "ca.key", "-subj", "/CN=throwaway test CA", "-days", "2", "-out", "ca.pem");
    ca = readFileSync(join(dir, "ca.pem"));
    const relayLeaf = leaf("relay", "0x0A", [`*.${DOMAIN}`, DOMAIN]);
    current = leaf("inst1", "0x0B", [HOST]);
    target = httpServer((q, r) => { seen.push({ host: q.headers.host, ip: String(q.headers["orcie-client-ip"] ?? ""), headers: q.headers }); r.end("from the instance"); });
    const targetPort = await new Promise<number>((r) => target.listen(0, "127.0.0.1", () => r((target.address() as { port: number }).port)));
    relay = createRelay({ tunnelHost: TUNNEL_HOST, domain: DOMAIN, log: () => undefined, sni: {},
      cap: new TrafficCap({ file: join(dir, "cap.json"), readIface: () => undefined }),
      tls: { certFile: join(dir, "relay.pem"), keyFile: join(dir, "relay.key") },
      lookups: { get: async (n) => (n === NAME ? { kind: "ok", rec: { name: n, instanceId: "i1", publicKey: key.publicKey, revoked: false } } : { kind: "unknown" }), forget: () => undefined, cached: () => true, allowNew: () => true } });
    void relayLeaf;
    relayPort = await new Promise<number>((r) => relay.server.listen(0, "127.0.0.1", () => r((relay.server.address() as { port: number }).port)));
    const t = openTunnel({ relay: `https://127.0.0.1:${relayPort}`, tunnelHost: TUNNEL_HOST, name: NAME, instanceId: "i1", key: key.privateKey, target: { host: "127.0.0.1", port: targetPort },
      publicHost: HOST, ca, passthrough: () => current, onState: (s) => states.push(s.kind) });
    close = () => t.close();
    for (let i = 0; i < 500 && !(relay.tunnels().includes(NAME) && states.includes("ready")); i++) await new Promise((r) => setTimeout(r, 10));
  });
  afterAll(() => { close?.(); relay?.close(); target?.close(); rmSync(dir, { recursive: true, force: true }); });

  const get = (o: { host?: string; servername?: string;  } = {}) => new Promise<{ status?: number; body: string; serial?: string; socket: TLSSocket }>((resolve, reject) => {
    const q = httpsRequest({ host: "127.0.0.1", port: relayPort, path: "/p?x=1", servername: o.servername ?? HOST, headers: { host: o.host ?? HOST }, ca, agent: false, checkServerIdentity: () => undefined }, (x) => {
      const sk = x.socket as TLSSocket; const serial = sk.getPeerCertificate().serialNumber; // read now: a kept-alive socket is released at the end
      let b = ""; x.on("data", (d) => { b += d; });
      x.on("end", () => resolve({ status: x.statusCode, body: b, serial, socket: sk }));
    });
    q.on("error", reject); q.end();
  });

  it("the visitor sees the instance's own certificate, and the request reaches the listener with the address from the frame", async () => {
    const r = await get();
    expect([r.status, r.body, r.serial]).toEqual([200, "from the instance", "0B"]);
    expect(seen.at(-1)).toMatchObject({ host: HOST, ip: "127.0.0.1" });
  });

  it("answers 421 when the Host isn't the name in the hello, and sends nothing to the listener", async () => {
    const before = seen.length;
    const r = await get({ host: `other.${DOMAIN}` });
    expect(r.status).toBe(421);
    expect(seen.length).toBe(before);
  });

  it("scenario 18 at the instance's own end: two Host headers, an absolute-form target and `//host` get 421 and send nothing to the listener", async () => {
    const before = seen.length;
    for (const head of [
      `GET /p HTTP/1.1\r\nhost: ${HOST}\r\nhost: ${HOST}\r\nconnection: close\r\n\r\n`,
      `GET /p HTTP/1.1\r\nhost: ${HOST}\r\nhost: evil.example\r\nconnection: close\r\n\r\n`,
      `GET http://${HOST}/p HTTP/1.1\r\nhost: ${HOST}\r\nconnection: close\r\n\r\n`,
      `GET //evil.example/p HTTP/1.1\r\nhost: ${HOST}\r\nconnection: close\r\n\r\n`,
    ]) {
      const out = await new Promise<string>((resolve) => {
        const sock = tlsConnect({ host: "127.0.0.1", port: relayPort, servername: HOST, ca, checkServerIdentity: () => undefined }, () => sock.write(head));
        let b = ""; sock.on("data", (d) => { b += d; }); sock.on("close", () => resolve(b)); sock.on("error", () => resolve(b));
        setTimeout(() => sock.destroy(), 1500);
      });
      expect(out, head).toMatch(/^HTTP\/1.1 421/);
    }
    expect(seen.length).toBe(before);
  });

  it("a visitor-set orcie-client-ip is dropped: the address comes only from the frame", async () => {
    await new Promise<void>((resolve, reject) => {
      const q = httpsRequest({ host: "127.0.0.1", port: relayPort, path: "/", servername: HOST, headers: { host: HOST, "orcie-client-ip": "6.6.6.6" }, ca, agent: false, checkServerIdentity: () => undefined }, (x) => { x.resume(); x.on("end", () => resolve()); });
      q.on("error", reject); q.end();
    });
    expect(seen.at(-1)?.ip).toBe("127.0.0.1");
  });

  it("a renewed certificate is served to new connections, and an open connection keeps working on the old one", async () => {
    // one TLS connection held open by hand, two requests on it, the certificate renewed in between
    const sock = tlsConnect({ host: "127.0.0.1", port: relayPort, servername: HOST, ca, checkServerIdentity: () => undefined });
    await new Promise<void>((r, j) => { sock.once("secureConnect", () => r()); sock.once("error", j); });
    expect(sock.getPeerCertificate().serialNumber).toBe("0B");
    const ask = () => new Promise<string>((resolve) => {
      let buf = ""; const on = (d: Buffer) => { buf += d; if (buf.includes("from the instance")) { sock.off("data", on); resolve(buf); } };
      sock.on("data", on); sock.write(`GET /k HTTP/1.1\r\nhost: ${HOST}\r\n\r\n`);
    });
    expect(await ask()).toContain("200 OK");
    current = leaf("inst2", "0x0C", [HOST]);
    expect((await get()).serial).toBe("0C"); // a new connection has the renewed certificate
    expect(await ask()).toContain("200 OK"); // the open one carries on
    sock.destroy();
  });
});
