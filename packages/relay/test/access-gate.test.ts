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
import { NOT_CONNECTED_TEXT, openTunnel } from "../src/client.js";
import { InstanceLimits } from "../src/instance-limits.js";
import { createRelay, type Relay } from "../src/relay.js";

let hasOpenssl = true;
try { execFileSync("openssl", ["version"]); } catch { hasOpenssl = false; }
const DOMAIN = "orcie.automapal.com";
const TUNNEL_HOST = `relay.${DOMAIN}`;
const NAME = "ann";
const HOST = `${NAME}.${DOMAIN}`;
const key = generateKeyPairSync("ed25519");

describe.skipIf(!hasOpenssl)("cloud access off: one plain page on every path", () => {
  let dir: string, ca: Buffer, relay: Relay, relayPort: number, target: HttpServer, close: () => void;
  let on = false;
  let hits = 0;
  const states: string[] = [];
  const ssl = (...a: string[]) => execFileSync("openssl", a, { cwd: dir, stdio: "pipe" });
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "relay-gate-"));
    ssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "ca.key", "-subj", "/CN=throwaway test CA", "-days", "2", "-out", "ca.pem");
    ca = readFileSync(join(dir, "ca.pem"));
    const leaf = (out: string, serial: string, sans: string[]) => {
      ssl("req", "-newkey", "rsa:2048", "-nodes", "-keyout", `${out}.key`, "-subj", `/CN=${sans[0]}`, "-out", `${out}.csr`);
      writeFileSync(join(dir, `${out}.cnf`), `subjectAltName=${sans.map((x) => `DNS:${x}`).join(",")}\n`);
      ssl("x509", "-req", "-in", `${out}.csr`, "-CA", "ca.pem", "-CAkey", "ca.key", "-set_serial", serial, "-days", "2", "-extfile", `${out}.cnf`, "-out", `${out}.pem`);
      return { cert: readFileSync(join(dir, `${out}.pem`), "utf8"), key: readFileSync(join(dir, `${out}.key`), "utf8") };
    };
    leaf("relay", "0x0A", [`*.${DOMAIN}`, DOMAIN]);
    const inst = leaf("inst1", "0x0B", [HOST]);
    target = httpServer((_q, r) => { hits++; r.end("the app"); });
    const targetPort = await new Promise<number>((r) => target.listen(0, "127.0.0.1", () => r((target.address() as { port: number }).port)));
    relay = createRelay({ tunnelHost: TUNNEL_HOST, domain: DOMAIN, log: () => undefined, sni: {},
      cap: new TrafficCap({ file: join(dir, "cap.json"), readIface: () => undefined }),
      tls: { certFile: join(dir, "relay.pem"), keyFile: join(dir, "relay.key") },
      lookups: { get: async (n) => (n === NAME ? { kind: "ok", rec: { name: n, instanceId: "i1", publicKey: key.publicKey, revoked: false } } : { kind: "unknown" }), forget: () => undefined, cached: () => true, allowNew: () => true } });
    relayPort = await new Promise<number>((r) => relay.server.listen(0, "127.0.0.1", () => r((relay.server.address() as { port: number }).port)));
    // A tight allowance: the 3rd request without a session in a minute would be a 429 if anything were counted.
    const limits = new InstanceLimits({ apiPerMinute: 3, pagePerMinute: 3 });
    const t = openTunnel({ relay: `https://127.0.0.1:${relayPort}`, tunnelHost: TUNNEL_HOST, name: NAME, instanceId: "i1", key: key.privateKey, target: { host: "127.0.0.1", port: targetPort },
      publicHost: HOST, ca, passthrough: () => inst, limits, enabled: () => on, onState: (s) => states.push(s.kind) });
    close = () => t.close();
    for (let i = 0; i < 500 && !(relay.tunnels().includes(NAME) && states.includes("ready")); i++) await new Promise((r) => setTimeout(r, 10));
  });
  afterAll(() => { close?.(); relay?.close(); target?.close(); rmSync(dir, { recursive: true, force: true }); });

  const get = (path: string, method = "GET", extra: Record<string, string> = {}) => new Promise<{ status?: number; body: string; type?: string; lang?: string }>((resolve, reject) => {
    const q = httpsRequest({ host: "127.0.0.1", port: relayPort, path, method, servername: HOST, headers: { host: HOST, ...extra }, ca, agent: false, checkServerIdentity: () => undefined }, (x) => {
      let b = ""; x.setEncoding("utf8"); x.on("data", (d) => { b += d; });
      x.on("end", () => resolve({ status: x.statusCode, body: b, type: String(x.headers["content-type"]), lang: String(x.headers["content-language"]) }));
    });
    q.on("error", reject); q.end();
  });

  it("off: /settings/two-factor and /api/* get the page, never a 429, and nothing reaches the listener", async () => {
    for (let i = 0; i < 10; i++) {
      for (const p of ["/settings/two-factor", "/api/auth/state", "/", "/assets/app-abc12345.js"]) {
        const r = await get(p);
        expect([r.status, r.type]).toEqual([503, "text/html; charset=utf-8"]);
        expect(r.body).toContain(NOT_CONNECTED_TEXT.replace("'", "&#39;"));
        expect(r.body).not.toMatch(/<form|<input|<script|fetch\(/i);
      }
    }
    expect((await get("/api/anything", "POST")).status).toBe(503);
    expect(hits).toBe(0);
  });

  it("#644 off: a zh-CN browser gets the page in Simplified Chinese, still with nothing reaching the listener", async () => {
    const r = await get("/", "GET", { "accept-language": "zh-CN,zh;q=0.9,en;q=0.8" });
    expect([r.status, r.lang]).toEqual([503, "zh-CN"]);
    expect(r.body).toContain("云端访问已关闭");
    expect((await get("/", "GET", { "accept-language": "zh-TW" })).lang).toBe("en");
    expect(hits).toBe(0);
  });

  it("on: the same paths reach the listener", async () => {
    on = true;
    expect((await get("/settings/two-factor")).body).toBe("the app");
    expect(hits).toBe(1);
  });

  it("on: hashed shell assets don't count toward the allowance, so a page load is never a 429", async () => {
    on = true;
    for (let i = 0; i < 12; i++) expect((await get(`/assets/app-abc1234${i % 10}x.js`)).status).toBe(200);
    expect((await get("/")).status).toBe(200); // the allowance of 3 is still whole
  });
});
