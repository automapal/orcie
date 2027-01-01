// #388 audit (Q42, "the cloud address before cloud access is on"), the relay's half: with the owner's switch off, every path on
// the address is one plain page saying it isn't on and how to turn it on, with no sign-in form and no API calls, a 503 and never
// a 429. Checked both ways a visitor's traffic is carried: raw TLS to the instance (it has its own certificate), and TLS ended
// at the relay (no certificate yet, or certificates not on). The Mac's half (off by default, the wiring, the switch only from
// the home network) is packages/server/test/cloud/d388-audit.test.ts.
// Author: [automapal-orcie-be]
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as httpServer, type Server as HttpServer } from "node:http";
import { request as httpsRequest } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect as tlsConnect } from "node:tls";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_CAP, TrafficCap } from "../src/cap.js";
import { NOT_CONNECTED_TEXT, openTunnel } from "../src/client.js";
import { InstanceLimits } from "../src/instance-limits.js";
import { createRelay, type Relay } from "../src/relay.js";

let hasOpenssl = true;
try { execFileSync("openssl", ["version"]); } catch { hasOpenssl = false; }
const DOMAIN = "orcie.automapal.com";
const TUNNEL_HOST = `relay.${DOMAIN}`;
const key = generateKeyPairSync("ed25519");

type World = { relayPort: number; host: string; hits: () => number; setOn: (v: boolean) => void };
const worlds: Record<"raw" | "relay", World> = {} as Record<"raw" | "relay", World>;
let dir: string, ca: Buffer;
const closers: Array<() => void> = [];

beforeAll(async () => {
  if (!hasOpenssl) return;
  dir = mkdtempSync(join(tmpdir(), "relay-d388-"));
  const ssl = (...a: string[]) => execFileSync("openssl", a, { cwd: dir, stdio: "pipe" });
  ssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "ca.key", "-subj", "/CN=throwaway test CA", "-days", "2", "-out", "ca.pem");
  ca = readFileSync(join(dir, "ca.pem"));
  const leaf = (out: string, serial: string, sans: string[]) => {
    ssl("req", "-newkey", "rsa:2048", "-nodes", "-keyout", `${out}.key`, "-subj", `/CN=${sans[0]}`, "-out", `${out}.csr`);
    writeFileSync(join(dir, `${out}.cnf`), `subjectAltName=${sans.map((x) => `DNS:${x}`).join(",")}\n`);
    ssl("x509", "-req", "-in", `${out}.csr`, "-CA", "ca.pem", "-CAkey", "ca.key", "-set_serial", serial, "-days", "2", "-extfile", `${out}.cnf`, "-out", `${out}.pem`);
    return { cert: readFileSync(join(dir, `${out}.pem`), "utf8"), key: readFileSync(join(dir, `${out}.key`), "utf8") };
  };
  leaf("relay", "0x0A", [`*.${DOMAIN}`, DOMAIN]);
  const inst = leaf("inst1", "0x0B", [`ann.${DOMAIN}`]);
  for (const [mode, name] of [["raw", "ann"], ["relay", "bob"]] as const) {
    let hits = 0, on = false;
    const states: string[] = [];
    const target: HttpServer = httpServer((_q, r) => { hits++; r.end("the app"); });
    target.on("upgrade", (_q, s) => { hits++; s.end("HTTP/1.1 101 Switching Protocols\r\norcie-auth: session\r\nupgrade: websocket\r\nconnection: upgrade\r\n\r\n"); });
    const targetPort = await new Promise<number>((r) => target.listen(0, "127.0.0.1", () => r((target.address() as { port: number }).port)));
    // Tight allowances everywhere: the 4th request without a session in a minute would be a 429 if anything were counted.
    const relay: Relay = createRelay({ tunnelHost: TUNNEL_HOST, domain: DOMAIN, log: () => undefined, sni: {},
      cap: new TrafficCap({ file: join(dir, `cap-${mode}.json`), readIface: () => undefined, cfg: { ...DEFAULT_CAP, unauthPerMinute: 3, unauthPagePerMinute: 3 } }),
      tls: { certFile: join(dir, "relay.pem"), keyFile: join(dir, "relay.key") },
      lookups: { get: async (n) => (n === name ? { kind: "ok", rec: { name: n, instanceId: "i1", publicKey: key.publicKey, revoked: false } } : { kind: "unknown" }), forget: () => undefined, cached: () => true, allowNew: () => true } });
    const relayPort = await new Promise<number>((r) => relay.server.listen(0, "127.0.0.1", () => r((relay.server.address() as { port: number }).port)));
    const t = openTunnel({ relay: `https://127.0.0.1:${relayPort}`, tunnelHost: TUNNEL_HOST, name, instanceId: "i1", key: key.privateKey,
      target: { host: "127.0.0.1", port: targetPort }, publicHost: `${name}.${DOMAIN}`, ca,
      ...(mode === "raw" ? { passthrough: () => inst } : {}),
      limits: new InstanceLimits({ apiPerMinute: 3, pagePerMinute: 3 }), enabled: () => on, onState: (s) => states.push(s.kind) });
    closers.push(() => t.close(), () => relay.close(), () => target.close());
    for (let i = 0; i < 500 && !(relay.tunnels().includes(name) && states.includes("ready")); i++) await new Promise((r) => setTimeout(r, 10));
    worlds[mode] = { relayPort, host: `${name}.${DOMAIN}`, hits: () => hits, setOn: (v) => { on = v; } };
  }
}, 60_000);
afterAll(() => { for (const c of closers) c(); if (dir) rmSync(dir, { recursive: true, force: true }); });

const get = (w: World, path: string, method = "GET", extra: Record<string, string> = {}) => new Promise<{ status?: number; body: string; type?: string }>((resolve, reject) => {
  const q = httpsRequest({ host: "127.0.0.1", port: w.relayPort, path, method, servername: w.host, headers: { host: w.host, ...extra }, ca, agent: false, checkServerIdentity: () => undefined }, (x) => {
    let b = ""; x.setEncoding("utf8"); x.on("data", (d) => { b += d; });
    x.on("end", () => resolve({ status: x.statusCode, body: b, type: String(x.headers["content-type"]) }));
  });
  q.on("error", reject); q.end();
});
/** A WebSocket upgrade through the address; what comes back before the connection ends (or "" if it is simply cut). */
const upgrade = (w: World) => new Promise<string>((resolve) => {
  const s = tlsConnect({ host: "127.0.0.1", port: w.relayPort, servername: w.host, ca, checkServerIdentity: () => undefined }, () => {
    s.write(`GET /api/ws HTTP/1.1\r\nhost: ${w.host}\r\nupgrade: websocket\r\nconnection: upgrade\r\nsec-websocket-key: dGhlIHNhbXBsZSBub25jZQ==\r\nsec-websocket-version: 13\r\n\r\n`);
  });
  let b = ""; s.setEncoding("latin1"); s.on("data", (d) => { b += d; });
  const done = () => resolve(b); s.on("end", done); s.on("close", done); s.on("error", done);
  setTimeout(() => { s.destroy(); }, 3000);
});
const PATHS = ["/", "/settings/two-factor", "/api/auth/state", "/assets/app-abc12345.js", "/favicon.ico", "/sign-in?next=%2F"];
const statusOf = (raw: string) => Number(/^HTTP\/1\.1 (\d{3})/.exec(raw)?.[1] ?? 0);
// Each request here is its own TLS connection (the off page also says connection: close). The raw-TLS tests stay under the
// relay's PASSTHROUGH_PER_MINUTE (60 handshakes a minute from one address): past it the relay cuts the handshake, a flood
// guard and not the 429 this issue is about.

describe.skipIf(!hasOpenssl)("#388 audit: the cloud address before cloud access is on", () => {
  it("(1) raw TLS to the instance: every path and method, 3 rounds, is the plain 503 page and nothing reaches the app", async () => {
    const w = worlds.raw;
    for (let i = 0; i < 3; i++) for (const p of PATHS) {
      const r = await get(w, p, i % 2 ? "POST" : "GET");
      expect([p, r.status, r.type]).toEqual([p, 503, "text/html; charset=utf-8"]);
      expect(r.body).toContain(NOT_CONNECTED_TEXT.replace("'", "&#39;"));
    }
    expect(w.hits()).toBe(0);
  });

  it("(2) the page says it isn't on and to turn it on in Settings on your own network, with no form, script, link or request of its own", async () => {
    const r = await get(worlds.raw, "/settings/two-factor");
    expect(r.body).toMatch(/turned off/);
    expect(r.body).toMatch(/On your own network/);
    expect(r.body).toMatch(/Settings/);
    expect(r.body).not.toMatch(/<form|<input|<button|<script|<a\s|<link|<img|<iframe|fetch\(|XMLHttpRequest|src=|href=|action=/i);
  });

  it("(3) raw TLS: past every allowance (3 a minute here), still 503 and never 429, for pages, the API and WebSocket upgrades", async () => {
    const w = worlds.raw;
    for (let i = 0; i < 10; i++) expect((await get(w, "/api/auth/state")).status).toBe(503);
    for (let i = 0; i < 6; i++) expect(statusOf(await upgrade(w))).toBe(503);
    expect(w.hits()).toBe(0);
  });

  it("(4) on: the same address reaches the app, and hashed shell assets don't spend the allowance (where the 429 came from)", async () => {
    const w = worlds.raw; w.setOn(true);
    try {
      for (let i = 0; i < 12; i++) expect((await get(w, `/assets/app-abc1234${i % 10}x.js`)).status).toBe(200);
      expect((await get(w, "/")).body).toBe("the app");
    } finally { w.setOn(false); }
  });

  it("(5) TLS ended at the relay (no instance certificate): one GET of each path is the plain 503 page and nothing reaches the app", async () => {
    const w = worlds.relay;
    for (const p of PATHS.slice(0, 3)) {
      const r = await get(w, p);
      expect([p, r.status, r.type]).toEqual([p, 503, "text/html; charset=utf-8"]);
      expect(r.body).toContain(NOT_CONNECTED_TEXT.replace("'", "&#39;"));
    }
    expect(w.hits()).toBe(0);
  });

  // Closed by Q115 [automapal-orcie-fe-3]
  it("(6) TLS ended at the relay: the off page doesn't count against the relay's own unauth allowance, so reloading it (or the shell's own requests) stays a 503, never the relay's 429", async () => {
    const w = worlds.relay;
    const seen: number[] = [];
    for (let i = 0; i < 10; i++) seen.push((await get(w, i % 2 ? "/api/auth/state" : "/settings/two-factor")).status ?? 0);
    expect(seen).toEqual(Array(10).fill(503));
  });

  // Closed by Q115 [automapal-orcie-fe-3]
  it("(7) TLS ended at the relay: a WebSocket upgrade while off gets the same 503 the raw-TLS path gives, past the relay's allowance too, never cut and never a 429", async () => {
    const w = worlds.relay;
    const seen: number[] = [];
    for (let i = 0; i < 6; i++) seen.push(statusOf(await upgrade(w)));
    expect(seen).toEqual(Array(6).fill(503));
    expect(w.hits()).toBe(0);
  });
});
