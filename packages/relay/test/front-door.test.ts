// The real tunnel client (client.ts) through a relay with TLS and the SNI front: the entry point every public address goes through.
// The deploy of the SNI front lost the visitor's address on this path; the other tests used a stand-in instance.
// Author: automapal-backend-dev-2.
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as httpServer, type IncomingHttpHeaders, type Server as HttpServer } from "node:http";
import { request as httpsRequest } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

describe.skipIf(!hasOpenssl)("the real tunnel client through the relay's TLS front door", () => {
  let dir: string, ca: Buffer, relay: Relay, relayPort: number, target: HttpServer, close: () => void;
  const seen: Array<{ host?: string; ip?: string; url?: string; headers: IncomingHttpHeaders }> = [];
  const ssl = (...a: string[]) => execFileSync("openssl", a, { cwd: dir, stdio: "pipe" });
  const states: string[] = [];

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "relay-front-"));
    ssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "ca.key", "-subj", "/CN=throwaway test CA", "-days", "2", "-out", "ca.pem");
    ca = readFileSync(join(dir, "ca.pem"));
    ssl("req", "-newkey", "rsa:2048", "-nodes", "-keyout", "relay.key", "-subj", `/CN=*.${DOMAIN}`, "-out", "relay.csr");
    writeFileSync(join(dir, "relay.cnf"), `subjectAltName=DNS:*.${DOMAIN},DNS:${DOMAIN}\n`);
    ssl("x509", "-req", "-in", "relay.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-set_serial", "0x0A", "-days", "2", "-extfile", "relay.cnf", "-out", "relay.pem");
    target = httpServer((q, r) => { seen.push({ host: q.headers.host, ip: String(q.headers["orcie-client-ip"] ?? ""), url: q.url, headers: q.headers }); r.setHeader("content-type", "text/plain"); r.end("from the instance"); });
    const targetPort = await new Promise<number>((r) => target.listen(0, "127.0.0.1", () => r((target.address() as { port: number }).port)));
    relay = createRelay({ tunnelHost: TUNNEL_HOST, domain: DOMAIN, log: () => undefined, sni: {},
      cap: new TrafficCap({ file: join(dir, "cap.json"), readIface: () => undefined }),
      tls: { certFile: join(dir, "relay.pem"), keyFile: join(dir, "relay.key") },
      lookups: { get: async (n) => (n === NAME ? { kind: "ok", rec: { name: n, instanceId: "i1", publicKey: key.publicKey, revoked: false } } : { kind: "unknown" }), forget: () => undefined, cached: () => true, allowNew: () => true } });
    relayPort = await new Promise<number>((r) => relay.server.listen(0, "127.0.0.1", () => r((relay.server.address() as { port: number }).port)));
    const t = openTunnel({ relay: `https://127.0.0.1:${relayPort}`, tunnelHost: TUNNEL_HOST, name: NAME, instanceId: "i1", key: key.privateKey,
      target: { host: "127.0.0.1", port: targetPort }, publicHost: HOST, ca, onState: (s) => states.push(s.kind) });
    close = () => t.close();
    for (let i = 0; i < 500 && !(relay.tunnels().includes(NAME) && states.includes("ready")); i++) await new Promise((r) => setTimeout(r, 10));
  });
  afterAll(() => { close?.(); relay?.close(); target?.close(); rmSync(dir, { recursive: true, force: true }); });

  it("the tunnel comes up through the front, and a visitor's request reaches the instance with the visitor's address", async () => {
    expect(states).toContain("ready"); // waited for in beforeAll: READY reaches the client a moment after the relay lists the tunnel
    const r = await new Promise<{ status?: number; body: string }>((resolve, reject) => {
      const q = httpsRequest({ host: "127.0.0.1", port: relayPort, path: "/hello?x=1", servername: HOST, headers: { host: HOST }, ca, agent: false, checkServerIdentity: () => undefined }, (x) => {
        let b = ""; x.on("data", (d) => { b += d; }); x.on("end", () => resolve({ status: x.statusCode, body: b }));
      });
      q.on("error", reject); q.end();
    });
    expect([r.status, r.body]).toEqual([200, "from the instance"]);
    expect(seen.at(-1)).toMatchObject({ host: HOST, ip: "127.0.0.1", url: "/hello?x=1" });
  });
});
