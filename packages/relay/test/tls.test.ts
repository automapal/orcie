// The relay ends TLS itself with the *.orcie.automapal.com wildcard, read from files and reloaded when they change. A throwaway
// CA made here with openssl stands in for Let's Encrypt.
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { request } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TLSSocket } from "node:tls";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TrafficCap } from "../src/cap.js";
import { openTunnel } from "../src/client.js";
import { createRelay, type Relay } from "../src/relay.js";

let hasOpenssl = true;
try { execFileSync("openssl", ["version"]); } catch { hasOpenssl = false; }
const DOMAIN = "orcie.automapal.com";
let dir: string, relay: Relay, port: number, inst: Server, ca: Buffer, closeTunnel: () => void;
const ssl = (...a: string[]) => execFileSync("openssl", a, { cwd: dir, stdio: "pipe" });
function leaf(out: string, serial: string) {
  ssl("req", "-newkey", "rsa:2048", "-nodes", "-keyout", `${out}.key`, "-subj", `/CN=*.${DOMAIN}`, "-out", `${out}.csr`);
  writeFileSync(join(dir, "ext.cnf"), `subjectAltName=DNS:*.${DOMAIN},DNS:${DOMAIN}\n`);
  ssl("x509", "-req", "-in", `${out}.csr`, "-CA", "ca.pem", "-CAkey", "ca.key", "-set_serial", serial, "-days", "2", "-extfile", "ext.cnf", "-out", `${out}.pem`);
}
const get = (host: string) => new Promise<{ status: number; body: string; serial: string }>((res, rej) => {
  const r = request({ host: "127.0.0.1", port, path: "/", servername: host, headers: { host }, ca, agent: false }, (x) => {
    let b = ""; x.on("data", (d) => { b += d; }); x.on("end", () => res({ status: x.statusCode!, body: b, serial: (x.socket as TLSSocket).getPeerCertificate().serialNumber }));
  });
  r.on("error", rej); r.end();
});

describe.skipIf(!hasOpenssl)("C1 relay over TLS (throwaway CA)", () => {
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "relay-tls-"));
    ssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "ca.key", "-subj", "/CN=throwaway test CA", "-days", "2", "-out", "ca.pem");
    ca = readFileSync(join(dir, "ca.pem"));
    leaf("a", "0x0A");
    renameSync(join(dir, "a.pem"), join(dir, "cert.pem")); renameSync(join(dir, "a.key"), join(dir, "cert.key"));
    const k = generateKeyPairSync("ed25519");
    const cap = new TrafficCap({ file: join(dir, "cap.json"), readIface: () => undefined });
    relay = createRelay({ tunnelHost: `relay.${DOMAIN}`, cap, domain: DOMAIN, log: () => undefined, tlsReloadMs: 50,
      tls: { certFile: join(dir, "cert.pem"), keyFile: join(dir, "cert.key") },
      lookups: { get: async (name) => ({ kind: "ok", rec: { name, instanceId: "i1", publicKey: k.publicKey, revoked: false } }), forget: () => undefined, cached: () => true, allowNew: () => true } });
    port = await new Promise<number>((r) => relay.server.listen(0, "127.0.0.1", () => r((relay.server.address() as { port: number }).port)));
    inst = createServer((req, res) => { res.writeHead(200, { "orcie-auth": "session" }); res.end(`hi ${req.headers.host}`); });
    const ip = await new Promise<number>((r) => inst.listen(0, "127.0.0.1", () => r((inst.address() as { port: number }).port)));
    const t = openTunnel({ relay: `https://127.0.0.1:${port}`, tunnelHost: `relay.${DOMAIN}`, name: "ann", instanceId: "i1", key: k.privateKey, target: { host: "127.0.0.1", port: ip }, publicHost: `ann.${DOMAIN}`, ca });
    closeTunnel = t.close;
    for (let i = 0; i < 300 && !relay.tunnels().includes("ann"); i++) await new Promise((r) => setTimeout(r, 10));
  }, 60_000);
  afterAll(() => { closeTunnel?.(); relay?.close(); inst?.close(); rmSync(dir, { recursive: true, force: true }); });

  it("the tunnel and a visitor both connect over TLS with the wildcard; the visitor reaches the instance", async () => {
    expect(relay.tunnels()).toEqual(["ann"]);
    const r = await get(`ann.${DOMAIN}`);
    expect([r.status, r.body, r.serial]).toEqual([200, `hi ann.${DOMAIN}`, "0A"]);
  });
  it("a renewed certificate dropped in place is served without a restart", async () => {
    leaf("b", "0x0B");
    renameSync(join(dir, "b.key"), join(dir, "cert.key")); renameSync(join(dir, "b.pem"), join(dir, "cert.pem"));
    let serial = "";
    for (let i = 0; i < 200 && serial !== "0B"; i++) { await new Promise((r) => setTimeout(r, 25)); serial = (await get(`ann.${DOMAIN}`)).serial; }
    expect(serial).toBe("0B");
  }, 30_000);
});
