// D74: the cloud's own host through the real relay, as on the VM. The relay sends `orcie.automapal.com` (exact) to the cloud on
// loopback with the visitor's real address in `orcie-client-ip`; the cloud serves sign-in and the website on that one origin.
// Two visitors with different addresses: IPv4 and IPv6 loopback, which exist on Linux and macOS alike.
import { generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request, type IncomingHttpHeaders, type Server } from "node:http";
import { connect, createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CLOUD_BODY_MAX, CLOUD_STREAMS_PER_IP, createRelay, HEADERS_MS, TrafficCap, type Lookups, type Relay } from "./public.js";
import { createGoogleClient } from "../src/google.js";
import { Names, SIGN_CLAIM } from "../src/names.js";
import { Registry } from "../src/registry.js";
import { createCloudServer } from "../src/server.js";
import { loadSite } from "../src/site.js";
import { SIGN_EXCHANGE } from "../src/web.js";
import { makeFakeGoogle } from "./fake-google.js";
import { makeCloud, rawX, TEST_NOW } from "./helpers.js";

const HOST = "orcie.automapal.com";
const ORIGIN = `https://${HOST}`;
const CLIENT_ID = "client-123.apps.googleusercontent.com";
const SECRET = "google-secret-never-shown";
const SITE = "<!doctype html><title>Orcie</title><p>The official site</p>\n";
const closers: (() => void)[] = [];
afterEach(() => { for (const f of closers.splice(0).reverse()) f(); });

const listen = (s: Server, host: string) => new Promise<number>((r) => s.listen(0, host, () => r((s.address() as { port: number }).port)));

/**
 * The relay's port, held on the two loopback addresses themselves (a visitor comes from 127.0.0.1 or ::1), never on the wildcard [::].
 * On macOS another process may listen on 127.0.0.1:<port> alone, and for connections to 127.0.0.1 that more specific listener wins over
 * a wildcard one: Lima's forwarding of a container's published port (limactl) did exactly that in the middle of a test and answered
 * the relay's requests with its own 404 (release 0.1.91, d919c45: "HTTP/1.1 404 Not Found", text/plain, "not found", not the relay).
 * With both exact addresses bound by us, a later bind of either by anyone else fails with EADDRINUSE. The port is picked by the OS on
 * 127.0.0.1 and then taken on ::1; if ::1 has it already, both are closed and another port is tried.
 */
export async function listenRelay(server: Server, tries = 8): Promise<{ port: number; stop: () => void }> {
  for (let i = 0; i < tries; i++) {
    const port = await listen(server, "127.0.0.1");
    // The second listener hands its connections to the same server, which cannot listen twice.
    const v6 = createNetServer((sock) => { server.emit("connection", sock); });
    const ok = await new Promise<boolean>((r) => { v6.once("error", () => r(false)); v6.listen(port, "::1", () => r(true)); });
    if (ok) return { port, stop: () => { v6.close(); } };
    await new Promise<void>((r) => server.close(() => r()));
  }
  throw new Error(`no port was free on both 127.0.0.1 and ::1 after ${tries} tries`);
}


async function boot(o: { pagesPerMinute?: number; globalBytes?: number; cloudDown?: boolean } = {}) {
  const c = makeCloud();
  const now = TEST_NOW;
  const g = makeFakeGoogle({ clientId: CLIENT_ID, secret: SECRET, nowS: () => now });
  const registry = new Registry({ dbPath: join(c.dir, "cloud.db"), nowMs: () => now * 1000 });
  const names = new Names({ dbPath: join(c.dir, "cloud.db"), registry, origin: ORIGIN, nowMs: () => now * 1000 });
  const google = createGoogleClient({ clientId: CLIENT_ID, clientSecret: () => SECRET, doFetch: g.doFetch, nowMs: () => now * 1000 });
  const siteDir = join(c.dir, "site");
  mkdirSync(siteDir);
  writeFileSync(join(siteDir, "index.html"), SITE);
  writeFileSync(join(siteDir, ".env"), "not served");
  const { server: cloud } = createCloudServer({ store: c.store, registry, names, google, subSecret: randomBytes(32), publicOrigin: ORIGIN, nowMs: () => now * 1000, site: loadSite(siteDir), pagesPerMinute: o.pagesPerMinute ?? 20 });
  // What the cloud is handed: every request, with the headers the relay sent.
  const seen: IncomingHttpHeaders[] = [];
  cloud.prependListener("request", (req) => { seen.push(req.headers); });
  const cloudPort = await listen(cloud, "127.0.0.1");
  if (o.cloudDown) cloud.close();
  closers.push(() => { cloud.close(); cloud.closeAllConnections(); names.close(); registry.close(); c.store.close(); rmSync(c.dir, { recursive: true, force: true }); });

  const counts = { gets: 0 };
  const lookups: Lookups = { get: async () => (counts.gets++, { kind: "unknown" }), forget: () => undefined, cached: () => true, allowNew: () => true };
  const capDir = mkdtempSync(join(tmpdir(), "relay-route-"));
  const cap = new TrafficCap({ file: join(capDir, "cap.json"), readIface: () => undefined, cfg: { globalBytes: o.globalBytes ?? 900e6, perNameBytes: 300e6, unauthNameBytes: 50e6, unauthPerMinute: 30, unauthResponseBytes: 256 * 1024 } });
  const relay: Relay = createRelay({ tunnelHost: `relay.${HOST}`, lookups, cap, domain: HOST, log: () => undefined, api: { host: HOST, port: cloudPort } });
  // Dual stack, so a visitor can come from 127.0.0.1 or from ::1.
  const bound = await listenRelay(relay.server);
  const port = bound.port;
  closers.push(() => { bound.stop(); relay.close(); relay.server.closeAllConnections(); rmSync(capDir, { recursive: true, force: true }); });
  const inst = generateKeyPairSync("ed25519");
  const s = registry.start(rawX(inst.publicKey), "test");
  if (!s.ok) throw new Error("start");
  const a = registry.approve(s.requestId, "google:google-sub-1");
  if (!a.ok) throw new Error("approve");
  return { port, cap, seen, counts, relay, now, instanceId: a.instanceId, instanceKey: inst.privateKey as KeyObject };
}
type T = Awaited<ReturnType<typeof boot>>;

/** A visitor's request to the relay, from `from` (127.0.0.1 or ::1), with exactly the Host given. */
function visit(t: T, host: string, path = "/", o: { from?: string; headers?: Record<string, string>; method?: string; body?: Buffer | string } = {}) {
  const from = o.from ?? "127.0.0.1";
  return new Promise<{ status: number; headers: IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const req = request({ host: from, port: t.port, path, method: o.method ?? "GET", localAddress: from, headers: { ...o.headers, host }, setHost: false }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (d) => { body += d; });
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body }));
    });
    req.on("error", (e) => (o.body ? resolve({ status: 0, headers: {}, body: "" }) : reject(e)));
    req.end(o.body);
  });
}
const signinPath = (t: T) => `/signin?${new URLSearchParams({ instance: t.instanceId, purpose: "signin", state: "s".repeat(32), nonce: "n".repeat(32), redirect_uri: "http://127.0.0.1:7821/api/auth/cloud/callback" })}`;

describe("D74: the cloud's own host through the relay", () => {
  it("serves the website and /signin on one origin; the cloud sees the real address, never a forwarded one", async () => {
    const t = await boot();
    const home = await visit(t, HOST, "/");
    expect([home.status, home.body]).toEqual([200, SITE]);
    expect(home.headers["content-security-policy"]).toContain("default-src 'none'");
    expect(home.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
    expect(home.headers["content-security-policy"]).not.toContain("script-src");
    expect((await visit(t, HOST, "/index.html")).body).toBe(SITE);
    expect((await visit(t, HOST, "/.env")).status).toBe(404);
    const head = await visit(t, HOST, "/", { method: "HEAD" });
    expect([head.status, head.body]).toEqual([200, ""]);

    const s = await visit(t, HOST, signinPath(t), { headers: { "orcie-client-ip": "203.0.113.9", "x-forwarded-for": "198.51.100.1", forwarded: "for=198.51.100.2", "x-real-ip": "198.51.100.3" } });
    expect(s.status).toBe(302);
    expect(String(s.headers["set-cookie"])).toMatch(/^__Host-orcie-flow=/);
    const last = t.seen.at(-1)!;
    expect(last["orcie-client-ip"]).toBe("127.0.0.1");
    expect(last.host).toBe(HOST);
    for (const k of ["x-forwarded-for", "forwarded", "x-real-ip"]) expect(last[k]).toBeUndefined();
  });

  it("a visitor forging orcie-client-ip is still limited by its real address; another address keeps its own bucket", async () => {
    const t = await boot({ pagesPerMinute: 2 });
    const forged = (i: number) => ({ "orcie-client-ip": `203.0.113.${i}`, "x-forwarded-for": `198.51.100.${i}` });
    expect((await visit(t, HOST, signinPath(t), { headers: forged(1) })).status).toBe(302);
    expect((await visit(t, HOST, signinPath(t), { headers: forged(2) })).status).toBe(302);
    const third = await visit(t, HOST, signinPath(t), { headers: forged(3) });
    expect([third.status, JSON.parse(third.body).error]).toEqual([429, "rate_limited"]);
    // Another visitor (IPv6 loopback here) is not locked out by the first one's flood.
    expect((await visit(t, HOST, signinPath(t), { from: "::1" })).status).toBe(302);
    expect(t.seen.at(-1)!["orcie-client-ip"]).toBe("::1");
  });

  it("the Host is normalised (case, a port, one trailing dot), then must match exactly; the apex never costs a name lookup", async () => {
    const t = await boot();
    for (const h of [HOST, "ORCIE.automapal.com", `${HOST}:443`, `ORCIE.automapal.com:443`, `${HOST}.`, `${HOST}.:443`]) {
      const r = await visit(t, h, "/");
      expect([h, r.status, r.body]).toEqual([h, 200, SITE]);
    }
    expect(t.seen).toHaveLength(6);
    expect(t.counts.gets).toBe(0);
    for (const h of [`${HOST}.evil`, `${HOST}.evil.com`, `x${HOST}`, `${HOST}..`, `${HOST}:x`, "automapal.com", "127.0.0.1"]) {
      const r = await visit(t, h, "/");
      expect([h, r.status, r.headers["x-orcie-relay-error"]]).toEqual([h, 400, "bad_host"]);
    }
    // A name under the domain goes to the tunnel side (here: no such name), never to the cloud.
    const name = await visit(t, `ann.${HOST}`, "/");
    expect([name.status, name.headers["x-orcie-relay-error"]]).toEqual([404, "name_unknown"]);
    expect(t.counts.gets).toBe(1);
    expect(t.seen).toHaveLength(6);
    // Two Host headers, one of them the cloud's: refused too.
    const raw = await new Promise<string>((res) => {
      const s = connect(t.port, "127.0.0.1", () => s.write(`GET / HTTP/1.1\r\nhost: ${HOST}\r\nhost: ann.${HOST}\r\nconnection: close\r\n\r\n`));
      let b = ""; s.on("data", (d) => { b += d; }); s.on("close", () => res(b));
    });
    expect(raw).toMatch(/^HTTP\/1.1 400/);
    expect(t.seen).toHaveLength(6);
  });

  it("an instance's signed calls get through: a real claim and a signed exchange, with a forged orcie-client-ip still ignored", async () => {
    const t = await boot();
    const signed = (label: string, body: Record<string, unknown>) => {
      const raw = JSON.stringify(body);
      return { raw, sig: sign(null, Buffer.concat([Buffer.from(label), Buffer.from(raw)]), t.instanceKey).toString("base64url") };
    };
    const claim = signed(SIGN_CLAIM, { instance_id: t.instanceId, name: "ann", nonce: randomBytes(16).toString("base64url"), iat: t.now });
    const r = await visit(t, HOST, "/api/v1/names", { method: "POST", body: claim.raw, headers: { "content-type": "application/json", "orcie-instance-signature": claim.sig, "orcie-client-ip": "203.0.113.9" } });
    expect(r.status).toBe(200);
    expect(JSON.parse(r.body)["request_id"]).toEqual(expect.any(String));
    expect(t.seen.at(-1)!["orcie-instance-signature"]).toBe(claim.sig);
    expect(t.seen.at(-1)!["orcie-client-ip"]).toBe("127.0.0.1");
    // The exchange: a good signature reaches the code check (invalid_code); without the header it would be 404 not_found.
    const ex = signed(SIGN_EXCHANGE, { instance_id: t.instanceId, code: "x".repeat(43), nonce: "n".repeat(32), iat: t.now });
    const e = await visit(t, HOST, "/api/v1/signin/exchange", { method: "POST", body: ex.raw, headers: { "content-type": "application/json", "orcie-instance-signature": ex.sig } });
    expect([e.status, JSON.parse(e.body).error]).toEqual([400, "invalid_code"]);
    const unsigned = await visit(t, HOST, "/api/v1/signin/exchange", { method: "POST", body: ex.raw, headers: { "content-type": "application/json" } });
    expect([unsigned.status, JSON.parse(unsigned.body).error]).toEqual([404, "not_found"]);
  });

  it("the relay's own name lookup can't be reached through the cloud's host, signed headers or not; the relay's own headers are dropped", async () => {
    const t = await boot();
    const sig = { "orcie-relay-iat": "1800000000", "orcie-relay-signature": "a".repeat(86) };
    for (const p of ["/api/v1/names/ann", "/api/v1/names/ann/", "/api/v1/names/ann?x=1", "/api/v1/x/../names/ann", "/api/v1/names/%61nn", "/api/v1/%2e%2e/v1/names/ann"]) {
      const r = await visit(t, HOST, p, { headers: sig });
      expect([p, r.status, r.headers["x-orcie-relay-error"]]).toEqual([p, 404, "not_found"]);
    }
    expect(t.seen).toHaveLength(0);
    await visit(t, HOST, "/", { headers: { ...sig, "orcie-instance-signature": "x", "orcie-auth": "session", "orcie-client-ip": "203.0.113.9" } });
    // The relay's own credentials and marks never reach the cloud from a visitor; an instance's signature does.
    expect(Object.keys(t.seen.at(-1)!).filter((k) => k.startsWith("orcie-")).sort()).toEqual(["orcie-client-ip", "orcie-instance-signature"]);
    expect(t.seen.at(-1)!["orcie-client-ip"]).toBe("127.0.0.1");
  });

  it("the website: a fixed folder, no traversal; every answer on the host carries HSTS", async () => {
    const t = await boot();
    for (const p of ["/..%2findex.html", "/..%2f..%2fetc%2fpasswd", "/../site/index.html", "/.env", "/site/index.html", "/index.html/", "/%2e%2e%2f.env"]) {
      const r = await visit(t, HOST, p);
      expect([p, r.status]).toEqual([p, 404]);
    }
    // Dot segments are resolved before the lookup, as a browser does: they can only land on a file of the site itself.
    expect((await visit(t, HOST, "/%2e%2e/index.html")).body).toBe(SITE);
    const home = await visit(t, HOST, "/");
    expect(home.headers["strict-transport-security"]).toBe("max-age=31536000");
    expect((await visit(t, HOST, "/nope")).headers["strict-transport-security"]).toBe("max-age=31536000");
  });

  it("a body over the cap is refused (declared or streamed); a slow request head is cut by the server's headers timeout", async () => {
    const t = await boot();
    const big = await visit(t, HOST, "/api/v1/names", { method: "POST", headers: { "content-length": String(CLOUD_BODY_MAX + 1) } });
    expect([big.status, big.headers["x-orcie-relay-error"]]).toEqual([413, "too_large"]);
    // Streamed past the cap with no length declared: the visitor gets a 413 page, not a reset connection.
    const streamed = await new Promise<string>((res) => {
      const sock = connect(t.port, "127.0.0.1", () => {
        sock.write(`PUT /api/v1/keys/lists HTTP/1.1\r\nhost: ${HOST}\r\ntransfer-encoding: chunked\r\n\r\n`);
        const chunk = Buffer.alloc(64 * 1024, 97);
        for (let i = 0; i < 5; i++) sock.write(`${chunk.length.toString(16)}\r\n${chunk.toString()}\r\n`);
      });
      let b = ""; sock.on("data", (d) => { b += d; }); sock.on("close", () => res(b)); sock.on("error", () => res(b));
    });
    expect(streamed).toMatch(/^HTTP\/1.1 413 /);
    expect(streamed).toContain("x-orcie-relay-error: too_large");
    expect(t.relay.server.headersTimeout).toBe(HEADERS_MS);
  });

  it("no upgrade to the cloud's host", async () => {
    const t = await boot();
    const raw = await new Promise<string>((res) => {
      const s = connect(t.port, "127.0.0.1", () => s.write(`GET / HTTP/1.1\r\nhost: ${HOST}\r\nconnection: Upgrade\r\nupgrade: websocket\r\n\r\n`));
      let b = ""; s.on("data", (d) => { b += d; }); s.on("close", () => res(b)); setTimeout(() => s.destroy(), 2000);
    });
    expect(raw).toMatch(/^HTTP\/1.1 400 bad_host/);
    expect(t.seen).toHaveLength(0);
  });

  it("its bytes count toward the global cap only; past the global cap it is refused like every name", async () => {
    const t = await boot({ globalBytes: 2000 });
    expect((await visit(t, HOST, "/")).status).toBe(200);
    expect(t.cap.used()).toBeGreaterThanOrEqual(SITE.length);
    expect(t.cap.usedBy(HOST)).toBe(0);
    expect(t.cap.usedBy("orcie")).toBe(0);
    for (let i = 0; i < 40 && t.cap.used() < 2000; i++) await visit(t, HOST, "/");
    const r = await visit(t, HOST, "/");
    expect([r.status, r.headers["x-orcie-relay-error"]]).toEqual([503, "cap_reached"]);
  });

  it("a cloud that is down: cloud_unreachable 503", async () => {
    const t = await boot({ cloudDown: true });
    const r = await visit(t, HOST, "/");
    expect([r.status, r.headers["x-orcie-relay-error"]]).toEqual([503, "cloud_unreachable"]);
  });

  it(`at most ${CLOUD_STREAMS_PER_IP} requests open at once from one address`, async () => {
    const t = await boot();
    // Requests whose bodies never finish stay open at the cloud.
    const socks = Array.from({ length: CLOUD_STREAMS_PER_IP }, () => connect(t.port, "127.0.0.1", function (this: ReturnType<typeof connect>) {
      this.write(`POST /api/v1/names HTTP/1.1\r\nhost: ${HOST}\r\ncontent-length: 100\r\n\r\n{`);
    }));
    closers.push(() => { for (const s of socks) s.destroy(); });
    const until = async (f: () => boolean) => { const s = Date.now(); while (!f()) { if (Date.now() - s > 3000) throw new Error("timed out"); await new Promise((r) => setTimeout(r, 10)); } };
    await until(() => t.seen.length === CLOUD_STREAMS_PER_IP);
    const r = await visit(t, HOST, "/");
    expect([r.status, r.headers["x-orcie-relay-error"]]).toEqual([429, "rate_limited"]);
    expect((await visit(t, HOST, "/", { from: "::1" })).status).toBe(200);
  });
});

describe("the test relay's port is held on both loopback addresses", () => {
  it("nobody else can bind the relay's port on 127.0.0.1 or ::1 while the test runs (the macOS shadowing that gave release 0.1.91 a stranger's 404)", async () => {
    const t = await boot();
    // Bound to the exact loopback address, never the wildcard (where Linux would also refuse a rival, but macOS lets a specific one win).
    expect((t.relay.server.address() as { address: string }).address).toBe("127.0.0.1");
    for (const host of ["127.0.0.1", "::1"]) {
      const other = createServer((_, res) => res.writeHead(404).end("not found"));
      const err = await new Promise<NodeJS.ErrnoException | undefined>((r) => { other.once("error", (e) => r(e)); other.listen(t.port, host, () => r(undefined)); });
      other.close();
      expect([host, err?.code]).toEqual([host, "EADDRINUSE"]);
    }
    // and the relay itself answers on both
    expect((await visit(t, HOST, "/")).status).toBe(200);
    expect((await visit(t, HOST, "/", { from: "::1" })).status).toBe(200);
  });
  it("when no port is free on both addresses within the tries, it is an error, not a half-bound relay", async () => {
    const t = createServer(); closers.push(() => { t.close(); t.closeAllConnections(); });
    await expect(listenRelay(t, 0)).rejects.toThrow("after 0 tries");
  });
});
