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
      if (u.startsWith("/up")) { let n = 0; q.on("data", (c: Buffer) => { n += c.length; }); q.on("end", () => r.end(`got ${n}`)); return; }
      if (u.startsWith("/big")) { r.end(Buffer.alloc(300 * 1024, 97)); return; }
      if (u.startsWith("/assets/")) { r.end(Buffer.alloc(300 * 1024, 98)); return; }
      if (u.startsWith("/mine")) { r.setHeader("orcie-auth", "session"); r.end(Buffer.alloc(300 * 1024, 99)); return; }
      r.end("from the instance");
    });
    // only a session's request gets the listener's 100 Continue, as the real listener does
    target.on("checkContinue", (q, r) => { if (q.url?.startsWith("/upsess")) { r.writeContinue(); target.emit("request", q, r); } else target.emit("request", q, r); });
    target.on("upgrade", (q, sk) => {
      seen.push({ host: q.headers.host, ip: String(q.headers["orcie-client-ip"] ?? ""), headers: q.headers });
      if (q.url?.startsWith("/ws")) { sk.write("HTTP/1.1 101 Switching Protocols\r\nconnection: Upgrade\r\nupgrade: websocket\r\n\r\n"); sk.on("data", (d) => sk.write(Buffer.concat([Buffer.from("echo:"), d]))); sk.on("error", () => undefined); }
      /* any other path never answers: nothing is signed in */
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

  const post = (path: string, bytes: number) => new Promise<{ status?: number; body: string }>((resolve, reject) => {
    const q = httpsRequest({ host: "127.0.0.1", port: relayPort, path, method: "POST", servername: HOST, headers: { host: HOST, "content-length": String(bytes) }, ca, agent: false, checkServerIdentity: () => undefined }, (x) => {
      let b = ""; x.on("data", (d) => { b += d; }); x.on("end", () => resolve({ status: x.statusCode, body: b }));
    });
    q.on("error", reject); q.end(Buffer.alloc(bytes, 120));
  });

  it("a small body goes through; a big one without a session is held at 256 KB, and one from a session goes through whole", async () => {
    now = new Date(now.getTime() + 3_600_000);
    expect(await post("/up/small", 1024)).toMatchObject({ status: 200, body: "got 1024" });
    now = new Date(now.getTime() + 61_000);
    const sess = await post("/upsess", 300 * 1024);
    expect(sess).toMatchObject({ status: 200, body: "got 307200" });
    now = new Date(now.getTime() + 61_000);
    const none = await post("/upnosess", 300 * 1024).catch(() => ({ status: 0, body: "" }));
    // the listener never said 100: at most 256 KB reached it, then the visitor was refused
    expect(none.status === 413 || none.status === 0 || (none.status === 200 && Number(/got (\d+)/.exec(none.body)?.[1]) <= 256 * 1024)).toBe(true);
    expect(none.body).not.toBe("got 307200");
  }, 30_000);

  it("a visitor can send at most 16 KB before the listener's 101", async () => {
    now = new Date(now.getTime() + 61_000);
    const sk = tlsConnect({ host: "127.0.0.1", port: relayPort, servername: HOST, ca, checkServerIdentity: () => undefined });
    await new Promise<void>((r, j) => { sk.once("secureConnect", () => r()); sk.once("error", j); });
    const closed = new Promise<boolean>((r) => { sk.on("close", () => r(true)); sk.on("error", () => undefined); setTimeout(() => r(false), 4000); });
    sk.write(`GET /hold HTTP/1.1\r\nhost: ${HOST}\r\nconnection: Upgrade\r\nupgrade: websocket\r\n\r\n`);
    await new Promise((r) => setTimeout(r, 200));
    sk.write(Buffer.alloc(20 * 1024, 120));
    expect(await closed).toBe(true);
    sk.destroy();
  });

  it("a WebSocket upgrade over carried TLS works end to end, carries the address, and each upgrade counts against the allowance", async () => {
    now = new Date(now.getTime() + 3_600_000);
    const open = async () => {
      const sk = tlsConnect({ host: "127.0.0.1", port: relayPort, servername: HOST, ca, checkServerIdentity: () => undefined });
      await new Promise<void>((r, j) => { sk.once("secureConnect", () => r()); sk.once("error", j); });
      let buf = ""; sk.on("data", (d) => { buf += d; }); sk.on("error", () => undefined);
      sk.write(`GET /ws HTTP/1.1\r\nhost: ${HOST}\r\nconnection: Upgrade\r\nupgrade: websocket\r\n\r\n`);
      for (let i = 0; i < 100 && !buf.includes("\r\n\r\n"); i++) await new Promise((r) => setTimeout(r, 20));
      return { sk, head: () => buf, more: () => buf };
    };
    const a = await open();
    expect(a.head()).toContain("101 Switching Protocols");
    expect(seen.at(-1)?.ip).toBe("127.0.0.1"); // the listener saw the address from the frame
    a.sk.write("ping");
    for (let i = 0; i < 100 && !a.more().includes("echo:ping"); i++) await new Promise((r) => setTimeout(r, 20));
    expect(a.more()).toContain("echo:ping"); // bytes go both ways after the 101
    a.sk.destroy();
    const b = await open(); const c = await open(); b.sk.destroy(); c.sk.destroy();
    const d = await open(); // the fourth in a minute (the allowance here is 3)
    expect(d.head()).toContain("429");
    d.sk.destroy();
  });
});
