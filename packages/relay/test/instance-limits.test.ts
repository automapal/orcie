// D97(a) slice 2, piece 3: the limits on traffic without a session, kept by the instance behind the relay's raw carry.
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
import { InstanceLimits } from "../src/instance-limits.js";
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
  let now = new Date("2026-12-14T10:00:00Z");
  const limits = new InstanceLimits({ now: () => now, apiPerMinute: 3, pagePerMinute: 4, monthlyBytes: 1024 * 1024 });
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
    target = httpServer((q, r) => {
      seen.push({ host: q.headers.host, ip: String(q.headers["orcie-client-ip"] ?? ""), headers: q.headers });
      const u = q.url ?? "/";
      if (u.startsWith("/big")) { r.end(Buffer.alloc(300 * 1024, 97)); return; }
      if (u.startsWith("/assets/")) { r.end(Buffer.alloc(300 * 1024, 98)); return; }
      if (u.startsWith("/mine")) { r.setHeader("orcie-auth", "session"); r.end(Buffer.alloc(300 * 1024, 99)); return; }
      r.end("from the instance");
    });
    const targetPort = await new Promise<number>((r) => target.listen(0, "127.0.0.1", () => r((target.address() as { port: number }).port)));
    relay = createRelay({ tunnelHost: TUNNEL_HOST, domain: DOMAIN, log: () => undefined, sni: {},
      cap: new TrafficCap({ file: join(dir, "cap.json"), readIface: () => undefined }),
      tls: { certFile: join(dir, "relay.pem"), keyFile: join(dir, "relay.key") },
      lookups: { get: async (n) => (n === NAME ? { kind: "ok", rec: { name: n, instanceId: "i1", publicKey: key.publicKey, revoked: false } } : { kind: "unknown" }), forget: () => undefined, cached: () => true, allowNew: () => true } });
    void relayLeaf;
    relayPort = await new Promise<number>((r) => relay.server.listen(0, "127.0.0.1", () => r((relay.server.address() as { port: number }).port)));
    const t = openTunnel({ relay: `https://127.0.0.1:${relayPort}`, tunnelHost: TUNNEL_HOST, name: NAME, instanceId: "i1", key: key.privateKey, target: { host: "127.0.0.1", port: targetPort },
      publicHost: HOST, ca, passthrough: () => current, limits, onState: (s) => states.push(s.kind) });
    close = () => t.close();
    for (let i = 0; i < 500 && !(relay.tunnels().includes(NAME) && states.includes("ready")); i++) await new Promise((r) => setTimeout(r, 10));
  });
  afterAll(() => { close?.(); relay?.close(); target?.close(); rmSync(dir, { recursive: true, force: true }); });

  const get = (o: { host?: string; servername?: string; path?: string } = {}) => new Promise<{ status?: number; body: string; serial?: string; socket: TLSSocket; headers: Record<string, unknown> }>((resolve, reject) => {
    const q = httpsRequest({ host: "127.0.0.1", port: relayPort, path: o.path ?? "/p?x=1", servername: o.servername ?? HOST, headers: { host: o.host ?? HOST }, ca, agent: false, checkServerIdentity: () => undefined }, (x) => {
      const sk = x.socket as TLSSocket; const serial = sk.getPeerCertificate().serialNumber; // read now: a kept-alive socket is released at the end
      let b = ""; x.on("data", (d) => { b += d; });
      x.on("close", () => {}); x.on("end", () => resolve({ status: x.statusCode, body: b, serial, socket: sk, headers: x.headers }));
    });
    q.on("error", reject); q.end();
  });

  it("30 API requests a minute per address becomes the configured number: the next one is 429, and a minute later it is allowed again", async () => {
    const codes: Array<number | undefined> = [];
    for (let i = 0; i < 4; i++) codes.push((await get({ path: "/api/x" })).status);
    expect(codes).toEqual([200, 200, 200, 429]);
    now = new Date(now.getTime() + 61_000);
    expect((await get({ path: "/api/x" })).status).toBe(200);
  });

  it("page loads have their own allowance, apart from the API's", async () => {
    now = new Date(now.getTime() + 61_000);
    const codes: Array<number | undefined> = [];
    for (let i = 0; i < 5; i++) codes.push((await get({ path: "/" })).status);
    expect(codes).toEqual([200, 200, 200, 200, 429]);
    expect((await get({ path: "/api/y" })).status).toBe(200); // the API still has its own
  });

  it("a response without a session is cut at 256 KB, a hashed asset isn't, and a session's response isn't limited and loses its mark", async () => {
    now = new Date(now.getTime() + 61_000);
    await expect(get({ path: "/big/1" })).rejects.toBeTruthy();
    now = new Date(now.getTime() + 61_000);
    const asset = await get({ path: "/assets/index-abcdefgh12.js" });
    expect([asset.status, asset.body.length]).toEqual([200, 300 * 1024]);
    now = new Date(now.getTime() + 61_000);
    const mine = await get({ path: "/mine" });
    expect([mine.status, mine.body.length]).toEqual([200, 300 * 1024]);
    expect(mine.headers).not.toHaveProperty("orcie-auth");
  });

  it("the monthly budget for traffic without a session ends answers for the month, and starts over next month", async () => {
    now = new Date("2027-01-02T10:00:00Z");
    for (let i = 0; i < 5; i++) { now = new Date(now.getTime() + 61_000); await get({ path: "/assets/index-abcdefgh12.js" }).catch(() => undefined); } // 5 x 300 KB: over 1 MB
    now = new Date(now.getTime() + 61_000);
    expect((await get({ path: "/api/z" })).status).toBe(503);
    now = new Date("2027-02-01T10:00:00Z");
    expect((await get({ path: "/api/z" })).status).toBe(200);
  });
});
