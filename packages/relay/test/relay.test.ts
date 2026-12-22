// C1 relay end to end on loopback: the real relay, the real tunnel client, a stand-in for the instance's public listener, and
// a cloud lookup we control. Every refusal in cloud-connect.md's "C1 interface" and the cap's rules for traffic without a session.
import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, request, type IncomingMessage, type Server } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TrafficCap, type CapConfig } from "../src/cap.js";
import { openTunnel, type TunnelState } from "../src/client.js";
import { createLookups, type Lookup, type Lookups } from "../src/lookup.js";
import { rawOf } from "../src/proof.js";
import { encode, FRAME } from "../src/frames.js";
import { createRelay, HANDSHAKES_PER_IP, PRE_SESSION_STREAMS_PER_IP, type Relay } from "../src/relay.js";

const DOMAIN = "orcie.automapal.com";
const TUNNEL_HOST = "relay.orcie.automapal.com";
const kp = () => generateKeyPairSync("ed25519");
const listen = (s: Server) => new Promise<number>((r) => s.listen(0, "127.0.0.1", () => r((s.address() as { port: number }).port)));
const until = async (f: () => boolean, ms = 3000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error("timed out"); await new Promise((r) => setTimeout(r, 10)); } };

interface Ctx {
  relay: Relay; port: number; inst: Server; instPort: number; dir: string; cap: TrafficCap;
  names: Map<string, Lookup>; seen: IncomingMessage[]; states: TunnelState[]; notices: Record<string, unknown>[];
  key: { publicKey: KeyObject; privateKey: KeyObject }; closers: (() => void)[]; unreachable: boolean;
  instBytes: number; upgradeExtra: number; newNamesLeft: number; gets: number; instUpEnded: number;
}
let c: Ctx;

async function setup(cfg?: Partial<CapConfig>) {
  const dir = mkdtempSync(join(tmpdir(), "relay-"));
  const names = new Map<string, Lookup>();
  const ctx = { names, unreachable: false, instBytes: 0, upgradeExtra: 0, newNamesLeft: Infinity, gets: 0, instUpEnded: 0 } as Ctx;
  // Every name counts as cached unless a test limits new names (newNamesLeft), as createLookups does for a visitor's address.
  const lookups: Lookups = { get: async (n) => (ctx.gets++, ctx.unreachable ? { kind: "unreachable" } : names.get(n) ?? { kind: "unknown" }), forget: () => undefined,
    cached: () => ctx.newNamesLeft === Infinity, allowNew: () => ctx.newNamesLeft-- > 0 };
  const cap = new TrafficCap({ file: join(dir, "cap.json"), readIface: () => undefined, cfg: { globalBytes: 900e6, perNameBytes: 300e6, unauthNameBytes: 50e6, unauthPerMinute: 30, unauthResponseBytes: 256 * 1024, ...cfg } });
  const relay = createRelay({ tunnelHost: TUNNEL_HOST, lookups, cap, domain: DOMAIN, log: () => undefined, recheckMs: 50, preSessionWaitMs: 300 });
  const port = await listen(relay.server);
  // The instance's public listener: echoes, marks a session when the request carries `cookie: s=1`.
  const seen: IncomingMessage[] = [];
  const inst = createServer((req, res) => {
    seen.push(req);
    const session = req.headers.cookie === "s=1";
    const head: Record<string, string> = { "content-type": "text/plain", "x-host": String(req.headers.host), "x-got-auth": String(req.headers["orcie-auth"] ?? ""), "x-ip": String(req.headers["orcie-client-ip"] ?? "") };
    if (session) head["orcie-auth"] = "session";
    // As the real listener does: a session's body gets an early 100, which tells the relay to let it through.
    if (session && req.headers["content-length"] !== undefined && req.headers["content-length"] !== "0") res.writeContinue();
    if (req.url?.startsWith("/early")) { req.on("data", (d: Buffer) => { ctx.instBytes += d.length; }); res.writeHead(401, head); res.end("no"); return; }
    if (req.url?.startsWith("/big") || req.url?.startsWith("/assets/")) { res.writeHead(200, head); res.end(Buffer.alloc(400 * 1024, 97)); return; }
    let body = "";
    req.on("data", (d: Buffer) => { ctx.instBytes += d.length; body += d; });
    req.on("end", () => { res.writeHead(200, head); res.end(req.url?.startsWith("/len") ? String(body.length) : `${req.method} ${req.url} ${body}`); });
  });
  inst.on("upgrade", (req, sock, uhead: Buffer) => {
    const session = req.headers.cookie === "s=1";
    ctx.upgradeExtra += uhead.length;
    if (!session) sock.on("data", (d: Buffer) => { ctx.upgradeExtra += d.length; });
    if (!session) { sock.end("HTTP/1.1 401 Unauthorized\r\ncontent-length: 0\r\n\r\n"); return; }
    sock.write("HTTP/1.1 101 Switching Protocols\r\nupgrade: echo\r\nconnection: Upgrade\r\norcie-auth: session\r\n\r\n");
    sock.on("data", (d) => sock.write(Buffer.concat([Buffer.from("echo:"), d])));
    sock.on("end", () => { ctx.instUpEnded++; });
  });
  const instPort = await listen(inst);
  Object.assign(ctx, { relay, port, inst, instPort, dir, cap, seen, states: [], notices: [], key: kp(), closers: [] });
  c = ctx;
}

function claim(name: string, publicKey = c.key.publicKey, instanceId = "inst_1") { c.names.set(name, { kind: "ok", rec: { name, instanceId, publicKey, revoked: false } }); }
function tunnel(name: string, o: { key?: KeyObject; instanceId?: string } = {}) {
  const t = openTunnel({ relay: `http://127.0.0.1:${c.port}`, tunnelHost: TUNNEL_HOST, name, instanceId: o.instanceId ?? "inst_1", key: o.key ?? c.key.privateKey,
    target: { host: "127.0.0.1", port: c.instPort }, publicHost: `${name}.${DOMAIN}`, onState: (s) => c.states.push(s), onNotice: (n) => c.notices.push(n) });
  c.closers.push(t.close);
  return t;
}
async function up(name: string) { claim(name); tunnel(name); await until(() => c.relay.tunnels().includes(name)); }

function get(host: string | undefined, path = "/", o: { method?: string; body?: string; headers?: Record<string, string>; rawHost?: string; port?: number } = {}) {
  return new Promise<{ status: number; headers: IncomingMessage["headers"]; body: string; aborted: boolean }>((resolve) => {
    const headers: Record<string, string> = { ...o.headers };
    if (host !== undefined) headers["host"] = host;
    const req = request({ host: "127.0.0.1", port: o.port ?? c.port, path, method: o.method ?? "GET", headers, setHost: false }, (res) => {
      let body = "";
      res.setEncoding("latin1");
      res.on("data", (d) => { body += d; });
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body, aborted: false }));
      res.on("error", () => resolve({ status: res.statusCode!, headers: res.headers, body, aborted: true }));
      res.on("aborted", () => resolve({ status: res.statusCode!, headers: res.headers, body, aborted: true }));
    });
    req.on("error", () => resolve({ status: 0, headers: {}, body: "", aborted: true }));
    req.end(o.body);
  });
}

beforeEach(async () => { await setup(); });
afterEach(() => { for (const f of c.closers) f(); c.relay.close(); c.inst.close(); c.inst.closeAllConnections(); rmSync(c.dir, { recursive: true, force: true }); });

describe("C1 relay: the tunnel", () => {
  it("a proven tunnel carries requests; the instance sees its public Host; bodies go both ways; orcie-auth is stripped both ways", async () => {
    await up("ann");
    await until(() => c.states.some((s) => s.kind === "ready")); // READY may still be in flight when the relay lists the tunnel
    await until(() => c.notices.some((n) => n["kind"] === "traffic"));
    expect(c.notices.find((n) => n["kind"] === "traffic")).toMatchObject({ usedBytes: 0, shareBytes: 300e6, globalCapBytes: 900e6 });
    const r = await get(`ann.${DOMAIN}`, "/x?y=1", { method: "POST", body: "hello", headers: { "orcie-auth": "session", cookie: "s=1", "orcie-client-ip": "6.6.6.6" } });
    expect(r.status).toBe(200);
    expect(r.body).toBe("POST /x?y=1 hello");
    expect(r.headers["x-host"]).toBe(`ann.${DOMAIN}`);
    expect(r.headers["x-got-auth"]).toBe(""); // a visitor can't send the mark to the instance
    expect(r.headers["orcie-auth"]).toBeUndefined(); // nor see it
    expect(r.headers["x-ip"]).toBe("127.0.0.1"); // the address the relay saw, never one the visitor sent
  });
  it("refuses a tunnel signed with another key, or for another instance id, or for a name the cloud doesn't know", async () => {
    claim("ann");
    await tunnel("ann", { key: kp().privateKey }).done;
    expect(c.states.at(-1)).toEqual({ kind: "refused", why: "bad_proof" });
    await tunnel("ann", { instanceId: "inst_2" }).done;
    expect(c.states.at(-1)).toEqual({ kind: "refused", why: "bad_proof" });
    await tunnel("bob").done;
    expect(c.states.at(-1)).toEqual({ kind: "refused", why: "name_unknown" });
    c.unreachable = true;
    await tunnel("ann").done;
    expect(c.states.at(-1)).toEqual({ kind: "refused", why: "cloud_unreachable" });
    expect(c.relay.tunnels()).toEqual([]);
  });
  it("only `GET /tunnel` with `Upgrade: orcie-tunnel` on the tunnel host opens a tunnel", async () => {
    const r = await new Promise<string>((res) => {
      const s = connect(c.port, "127.0.0.1", () => s.write(`GET /other HTTP/1.1\r\nhost: ${TUNNEL_HOST}\r\nconnection: Upgrade\r\nupgrade: orcie-tunnel\r\n\r\n`));
      let b = ""; s.on("data", (d) => { b += d; }); s.on("close", () => res(b));
    });
    expect(r).toMatch(/^HTTP\/1.1 404/);
  });
  it("a second proven tunnel for the name replaces the first, which is told", async () => {
    await up("ann");
    const first = c.closers.length;
    tunnel("ann");
    await until(() => c.notices.some((n) => n["why"] === "replaced"));
    expect(c.relay.tunnels()).toEqual(["ann"]);
    expect((await get(`ann.${DOMAIN}`)).status).toBe(200);
    expect(first).toBe(1);
  });
  it("a name the cloud revokes or gives another key is closed at the next check", async () => {
    await up("ann");
    c.names.set("ann", { kind: "unknown" });
    await until(() => c.relay.tunnels().length === 0 && c.notices.some((n) => n["why"] === "name_changed"));
  });
});

describe("C1 relay: routing by Host", () => {
  it("bad_host for anything but an exact `{name}.<domain>`", async () => {
    await up("ann");
    for (const h of [undefined, "", `ANN.${DOMAIN}`, `ann.${DOMAIN}.`, `x.ann.${DOMAIN}`, `ann.${DOMAIN}:443`, DOMAIN, `ann.${DOMAIN}.evil.com`, "127.0.0.1", "ann"]) {
      const r = await get(h);
      // No Host at all: Node's HTTP/1.1 parser answers 400 itself, before the relay sees the request.
      expect([h, r.status, r.headers["x-orcie-relay-error"]]).toEqual([h, 400, h === undefined ? undefined : "bad_host"]);
    }
  });
  it("two Host headers are refused", async () => {
    await up("ann");
    const r = await new Promise<string>((res) => {
      const s = connect(c.port, "127.0.0.1", () => s.write(`GET / HTTP/1.1\r\nhost: ann.${DOMAIN}\r\nhost: bob.${DOMAIN}\r\nconnection: close\r\n\r\n`));
      let b = ""; s.on("data", (d) => { b += d; }); s.on("close", () => res(b));
    });
    expect(r).toMatch(/^HTTP\/1.1 400/);
  });
  const rawExchange = (head: string) => new Promise<string>((res) => {
    const s = connect(c.port, "127.0.0.1", () => s.write(head));
    let b = ""; s.on("data", (d) => { b += d; }); s.on("close", () => res(b)); s.on("error", () => res(b)); setTimeout(() => { s.destroy(); }, 1500);
  });
  it("scenario 18: an absolute-form or `//host` target is refused at the relay and never reaches the instance, GET and upgrade", async () => {
    await up("ann");
    c.seen.length = 0;
    for (const head of [
      `GET http://ann.${DOMAIN}/x HTTP/1.1\r\nhost: ann.${DOMAIN}\r\nconnection: close\r\n\r\n`,
      `GET http://bob.${DOMAIN}/x HTTP/1.1\r\nhost: ann.${DOMAIN}\r\nconnection: close\r\n\r\n`,
      `GET //evil.example/x HTTP/1.1\r\nhost: ann.${DOMAIN}\r\nconnection: close\r\n\r\n`,
      `GET http://ann.${DOMAIN}/ws HTTP/1.1\r\nhost: ann.${DOMAIN}\r\nconnection: Upgrade\r\nupgrade: echo\r\n\r\n`,
      `GET /ws HTTP/1.1\r\nhost: ann.${DOMAIN}\r\nhost: bob.${DOMAIN}\r\nconnection: Upgrade\r\nupgrade: echo\r\n\r\n`,
    ]) {
      const r = await rawExchange(head);
      expect(r, head).toMatch(/^HTTP\/1.1 400/);
      expect(r, head).toContain("bad_host");
    }
    expect(c.seen).toHaveLength(0);
  });
  it("name_unknown 404, instance_offline 502, cloud_unreachable 503 (never routed from a stale answer)", async () => {
    expect((await get(`bob.${DOMAIN}`)).status).toBe(404);
    claim("ann");
    const off = await get(`ann.${DOMAIN}`);
    expect([off.status, off.headers["x-orcie-relay-error"]]).toEqual([502, "instance_offline"]);
    await up("ann");
    c.unreachable = true;
    const r = await get(`ann.${DOMAIN}`);
    expect([r.status, r.headers["x-orcie-relay-error"]]).toEqual([503, "cloud_unreachable"]);
  });
  it("#644: the offline page tells 'never connected' from 'connected before' (with the day last seen), in en or zh-CN", async () => {
    const utf8 = (b: string) => Buffer.from(b, "latin1").toString("utf8");
    claim("ann");
    const never = await get(`ann.${DOMAIN}`);
    expect([never.status, never.headers["x-orcie-relay-error"], never.headers["content-language"]]).toEqual([502, "instance_offline", "en"]);
    expect(never.body).toContain("hasn&#39;t connected to the cloud yet");
    expect(never.body).toContain("<code>sudo orcie setup --server</code>");
    expect(never.body).not.toContain("Last seen");
    expect(never.body).not.toMatch(/<script|<a |<form/i);
    expect(never.headers["content-security-policy"]).toBe("default-src 'none'; style-src 'unsafe-inline'");
    expect(never.headers["cache-control"]).toBe("no-store");
    expect(Number(never.headers["content-length"])).toBe(Buffer.byteLength(utf8(never.body)));
    c.names.set("bea", { kind: "ok", rec: { name: "bea", instanceId: "inst_2", publicKey: c.key.publicKey, revoked: false, tunnelSeenMs: Date.UTC(2026, 11, 21, 23, 59) } });
    const seen = await get(`bea.${DOMAIN}`);
    expect(seen.status).toBe(502);
    expect(seen.body).toContain("isn&#39;t connected right now");
    expect(seen.body).toContain("Last seen 21 December 2026.");
    expect(seen.body).not.toContain("23:59");
    const zh = await get(`bea.${DOMAIN}`, "/", { headers: { "accept-language": "zh-CN,zh;q=0.9,en;q=0.8" } });
    expect([zh.status, zh.headers["content-language"]]).toEqual([502, "zh-CN"]);
    expect(utf8(zh.body)).toContain("最近一次在线：2026年12月21日。");
    const head = await get(`bea.${DOMAIN}`, "/", { method: "HEAD" });
    expect([head.status, head.body]).toEqual([502, ""]);
  });
});

describe("C1 relay: traffic without a session", () => {
  it("a response over 256 KB without a session is cut; with a session, or a hashed asset, it goes through", async () => {
    await up("ann");
    expect((await get(`ann.${DOMAIN}`, "/big")).aborted).toBe(true);
    const s = await get(`ann.${DOMAIN}`, "/big", { headers: { cookie: "s=1" } });
    expect([s.status, s.body.length]).toEqual([200, 400 * 1024]);
    const a = await get(`ann.${DOMAIN}`, "/assets/index-AbCdEf12.js");
    expect([a.status, a.body.length]).toEqual([200, 400 * 1024]);
  });
  it("a tunnel's HELLO never trusts a held 'not found': claimed a moment after a visitor saw name_unknown, it is up at once (0.0.102)", async () => {
    // The real lookup cache (60 s) in front of a stand-in cloud that knows the name only once `claimed` is set.
    let claimed = false, asked = 0;
    const answer = (body: object, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    const lookups = createLookups({ cloud: "https://cloud.invalid", key: kp().privateKey, fetch: (async () => {
      asked++;
      return claimed ? answer({ name: "zed", instance_id: "inst_1", public_key: rawOf(c.key.publicKey), revoked: false }) : answer({ error: "not_found" }, 404);
    }) as unknown as typeof fetch });
    const relay = createRelay({ tunnelHost: TUNNEL_HOST, lookups, cap: c.cap, domain: DOMAIN, log: () => undefined, recheckMs: 60_000 });
    const port = await listen(relay.server);
    c.closers.push(() => relay.close());
    // A visitor (or the owner's own browser) asks for the name before the claim: "not found" is now held for 60 s.
    const seenFirst = await get(`zed.${DOMAIN}`, "/", { port });
    expect(seenFirst.status).toBe(404);
    expect(lookups.cachedUnknown!("zed")).toBe(true);
    claimed = true;
    const t0 = Date.now();
    const states: TunnelState[] = [];
    const t = openTunnel({ relay: `http://127.0.0.1:${port}`, tunnelHost: TUNNEL_HOST, name: "zed", instanceId: "inst_1", key: c.key.privateKey,
      target: { host: "127.0.0.1", port: c.instPort }, publicHost: `zed.${DOMAIN}`, onState: (st) => states.push(st) });
    c.closers.push(t.close);
    await until(() => relay.tunnels().includes("zed") || states.some((st) => st.kind === "refused"), 5000);
    expect(states.filter((st) => st.kind === "refused")).toEqual([]);
    expect(relay.tunnels()).toContain("zed");
    expect(Date.now() - t0).toBeLessThan(15_000);
    expect(asked).toBe(2); // the visitor's lookup, then a fresh one for the HELLO
  });
  it("30 API requests a minute per IP without a session, then rate_limited 429; a session isn't limited", async () => {
    await up("ann");
    for (let i = 0; i < 30; i++) expect((await get(`ann.${DOMAIN}`, "/api/session")).status).toBe(200);
    const r = await get(`ann.${DOMAIN}`, "/api/session");
    expect([r.status, r.headers["x-orcie-relay-error"]]).toEqual([429, "rate_limited"]);
    expect((await get(`ann.${DOMAIN}`, "/api/session", { headers: { cookie: "s=1" } })).status).toBe(200);
  });
  it("page loads (GET outside /api) have their own 120 a minute, so the sign-in page's assets can't use up the API's 30 (0.0.102)", async () => {
    await up("ann");
    // The app shell, its hashed assets and the icon: far more than 30, all answered.
    for (let i = 0; i < 40; i++) expect((await get(`ann.${DOMAIN}`, i % 2 ? `/assets/App-AbCdEf${String(i).padStart(2, "0")}.js` : "/")).status).toBe(200);
    // ...and the API still has all of its 30.
    for (let i = 0; i < 30; i++) expect((await get(`ann.${DOMAIN}`, "/api/session")).status).toBe(200);
    expect((await get(`ann.${DOMAIN}`, "/api/session")).status).toBe(429);
    // The page bucket has its own end: 120 in the minute, then 429 too.
    for (let i = 40; i < 120; i++) expect((await get(`ann.${DOMAIN}`, "/favicon.ico")).status).toBe(200);
    expect((await get(`ann.${DOMAIN}`, "/favicon.ico")).status).toBe(429);
    // "/api" itself and "/api?x" are API, not pages.
    expect((await get(`ann.${DOMAIN}`, "/api")).status).toBe(429);
  });
});

describe("C1 relay: request bodies (QA finding 1)", () => {
  it("a 2 MB POST without a session is cut at 256 KB: 413 or a closed connection, and the instance gets at most 256 KB", async () => {
    await up("ann");
    const r = await get(`ann.${DOMAIN}`, "/len", { method: "POST", body: "x".repeat(2 * 1024 * 1024) });
    expect(r.status === 413 || r.aborted).toBe(true);
    if (r.status === 413) expect(r.headers["x-orcie-relay-error"]).toBe("too_large");
    await new Promise((res) => setTimeout(res, 100));
    expect(c.instBytes).toBeLessThanOrEqual(256 * 1024 + 64 * 1024);
    // Every byte read was counted as it came, as traffic without a session.
    expect(c.cap.usedBy("ann")).toBeGreaterThan(256 * 1024);
    expect(c.cap.usedBy("ann")).toBeLessThan(1024 * 1024);
  });
  it("once the instance has answered without a session, the rest of the body is neither read on nor sent", async () => {
    await up("ann");
    const r = await get(`ann.${DOMAIN}`, "/early", { method: "POST", body: "x".repeat(200 * 1024) });
    expect(r.status === 401 || r.aborted).toBe(true);
    await new Promise((res) => setTimeout(res, 100));
    expect(c.instBytes).toBeLessThanOrEqual(200 * 1024);
    expect(c.cap.usedBy("ann")).toBeLessThan(400 * 1024);
  });
  it("a signed-in session's 1 MB upload goes through (the instance's early 100 lets it past the limit)", async () => {
    await up("ann");
    const r = await get(`ann.${DOMAIN}`, "/len", { method: "POST", body: "y".repeat(1024 * 1024), headers: { cookie: "s=1", "content-length": String(1024 * 1024) } });
    expect([r.status, r.body]).toEqual([200, String(1024 * 1024)]);
  });
  it("a visitor's own Expect: 100-continue doesn't count as a session", async () => {
    await up("ann");
    const r = await get(`ann.${DOMAIN}`, "/len", { method: "POST", body: "z".repeat(1024 * 1024), headers: { expect: "100-continue", "content-length": String(1024 * 1024) } });
    expect(r.status === 413 || r.aborted).toBe(true);
    expect(c.instBytes).toBeLessThanOrEqual(256 * 1024 + 64 * 1024);
  });
});

describe("C1 relay: parallel bodies without a session (QA, #124 at 2bee8b7, gap 1)", () => {
  it("40 parallel 200 KB POSTs from one IP: the per-IP and per-name limits hold, and the extra requests get 429", async () => {
    for (const f of c.closers) f(); c.relay.close(); c.inst.close(); c.inst.closeAllConnections(); rmSync(c.dir, { recursive: true, force: true });
    await setup({ unauthNameBytes: 2 * 1024 * 1024 });
    await up("ann");
    const rs = await Promise.all(Array.from({ length: 40 }, () => get(`ann.${DOMAIN}`, "/len", { method: "POST", body: "p".repeat(200 * 1024) })));
    await new Promise((res) => setTimeout(res, 100));
    const refused = rs.filter((r) => r.status === 429 || r.status === 503 || r.status === 413 || r.aborted).length;
    expect(rs.filter((r) => r.status === 429).length).toBeGreaterThan(0);
    // Without the limits all 40 bodies (8 MB) went down the tunnel; now at most the name's 2 MB plus one chunk per open stream.
    expect(c.instBytes).toBeLessThan(2 * 1024 * 1024 + PRE_SESSION_STREAMS_PER_IP * 64 * 1024);
    expect(refused).toBeGreaterThanOrEqual(10);
  });
  it("a signed-in session's upload still goes through once the name's budget without a session is used up", async () => {
    for (const f of c.closers) f(); c.relay.close(); c.inst.close(); c.inst.closeAllConnections(); rmSync(c.dir, { recursive: true, force: true });
    await setup({ unauthNameBytes: 1 });
    await up("ann");
    c.cap.add("ann", 10, false);
    const r = await get(`ann.${DOMAIN}`, "/len", { method: "POST", body: "y".repeat(300 * 1024), headers: { cookie: "s=1", "content-length": String(300 * 1024) } });
    expect([r.status, r.body]).toEqual([200, String(300 * 1024)]);
  });
});

/** A raw tunnel connection that sends one HELLO for `name` and resolves when the relay closes it (or with the refusal status). */
function hello(name: string, send = true) {
  return new Promise<{ status: string; sock: ReturnType<typeof connect> }>((resolve) => {
    const sock = connect(c.port, "127.0.0.1", () => sock.write(`GET /tunnel HTTP/1.1\r\nhost: ${TUNNEL_HOST}\r\nupgrade: orcie-tunnel\r\nconnection: Upgrade\r\n\r\n`));
    let buf = "";
    sock.on("data", (d: Buffer) => {
      buf += d.toString("latin1");
      const st = /^HTTP\/1\.1 (\d+)/.exec(buf)?.[1];
      if (st && st !== "101") { resolve({ status: st, sock }); return; }
      if (st === "101" && !send) { resolve({ status: st, sock }); return; }
      if (st === "101" && send && buf.includes("challenge")) { send = false; sock.write(encode(FRAME.HELLO, 0, { name, instance_id: "inst_x", signature: "x" })); }
    });
    sock.on("close", () => resolve({ status: "closed", sock }));
    sock.on("error", () => undefined);
  });
}

describe("C1 relay: tunnel handshakes (QA, #124 at 2bee8b7, gap 2)", () => {
  it("30 HELLOs with random names from one IP: the 21st and later are refused without reaching the cloud", async () => {
    c.newNamesLeft = 20;
    for (let i = 0; i < 30; i++) await hello(`rnd${i}x`);
    expect(c.gets).toBe(20);
  });
  it(`at most ${HANDSHAKES_PER_IP} unfinished handshakes per IP; the next gets 429`, async () => {
    const open = await Promise.all(Array.from({ length: HANDSHAKES_PER_IP }, () => hello("ann", false)));
    expect(open.every((o) => o.status === "101")).toBe(true);
    const extra = await hello("ann", false);
    expect(extra.status).toBe("429");
    for (const o of open) o.sock.destroy();
  });
});

describe("C1 relay: name lookups (QA finding 3)", () => {
  it("a visitor asking for names not cached is limited before the cloud is asked: rate_limited 429", async () => {
    await up("ann");
    c.newNamesLeft = 2;
    expect((await get(`zed1.${DOMAIN}`)).status).toBe(404);
    expect((await get(`zed2.${DOMAIN}`)).status).toBe(404);
    const r = await get(`zed3.${DOMAIN}`);
    expect([r.status, r.headers["x-orcie-relay-error"]]).toEqual([429, "rate_limited"]);
  });
  it("a cloud that can't be asked (401 relay_auth, or down) leaves open tunnels alone: cloud_unreachable, nothing closed", async () => {
    await up("ann");
    c.unreachable = true;
    await new Promise((res) => setTimeout(res, 200)); // several rechecks
    expect(c.relay.tunnels()).toEqual(["ann"]);
    expect((await get(`ann.${DOMAIN}`)).headers["x-orcie-relay-error"]).toBe("cloud_unreachable");
  });
});

describe("C1 relay: the cap", () => {
  it("past a name's share: cap_reached 503, and its tunnel is closed", async () => {
    for (const f of c.closers) f(); c.relay.close();
    await setup({ perNameBytes: 600 * 1024 });
    await up("ann");
    await get(`ann.${DOMAIN}`, "/big", { headers: { cookie: "s=1" } });
    await get(`ann.${DOMAIN}`, "/big", { headers: { cookie: "s=1" } });
    await until(() => c.relay.tunnels().length === 0 && c.notices.some((n) => n["why"] === "cap_reached"));
    const r = await get(`ann.${DOMAIN}`);
    expect([r.status, r.headers["x-orcie-relay-error"]]).toEqual([503, "cap_reached"]);
    // and a new tunnel for it is refused
    await tunnel("ann").done;
    expect(c.states.at(-1)).toEqual({ kind: "refused", why: "cap_reached" });
  });
  it("the 80% warning goes down the tunnel", async () => {
    await up("ann");
    c.relay.notice("ann", 80);
    await until(() => c.notices.some((n) => n["kind"] === "traffic_warning"));
    expect(c.notices.find((n) => n["kind"] === "traffic_warning")).toEqual({ kind: "traffic_warning", scope: "name", pct: 80 });
  });
});

describe("C1 relay: upgrades", () => {
  const upgrade = (cookie?: string) => new Promise<string>((res) => {
    const s = connect(c.port, "127.0.0.1", () => {
      s.write(`GET /ws HTTP/1.1\r\nhost: ann.${DOMAIN}\r\nconnection: Upgrade\r\nupgrade: echo\r\n${cookie ? `cookie: ${cookie}\r\n` : ""}orcie-auth: session\r\n\r\n`);
    });
    let b = "";
    s.on("data", (d) => { b += d; if (b.includes("\r\n\r\n") && b.startsWith("HTTP/1.1 101") && !b.includes("echo:")) s.write("ping"); if (b.includes("echo:ping")) s.end(); });
    s.on("close", () => res(b));
    setTimeout(() => s.destroy(), 2000);
  });
  it("a signed-in session's 101 goes through (the mark stripped) and carries bytes both ways", async () => {
    await up("ann");
    const b = await upgrade("s=1");
    expect(b).toMatch(/^HTTP\/1.1 101 /);
    expect(b).not.toMatch(/orcie-auth/i);
    expect(b).toContain("echo:ping");
  });
  it("a visitor that ends an upgraded stream ends it at the instance too (the relay's server keeps sockets half-open)", async () => {
    await up("ann");
    const b = await upgrade("s=1"); // ends its side after the echo, without destroying
    expect(b).toContain("echo:ping");
    await until(() => c.instUpEnded === 1);
  });
  it("without a session the instance's refusal comes back and nothing is upgraded", async () => {
    await up("ann");
    const b = await upgrade();
    expect(b).toMatch(/^HTTP\/1.1 401 /);
  });
  it("QA finding 2: no visitor bytes reach the instance before a session's 101", async () => {
    await up("ann");
    const b = await new Promise<string>((res) => {
      const s = connect(c.port, "127.0.0.1", () => s.write(`GET /ws HTTP/1.1\r\nhost: ann.${DOMAIN}\r\nconnection: Upgrade\r\nupgrade: echo\r\n\r\nearly-bytes-from-a-stranger`));
      let d = ""; s.on("data", (x) => { d += x; }); s.on("close", () => res(d)); setTimeout(() => s.destroy(), 1000);
    });
    expect(b).toMatch(/^HTTP\/1.1 401 /);
    expect(c.upgradeExtra).toBe(0);
  });
  it("QA finding 2: upgrades are limited per address before the lookup (30 a minute), with or without a session", async () => {
    await up("ann");
    for (let i = 0; i < 30; i++) expect(await upgrade()).toMatch(/^HTTP\/1.1 401 /);
    expect(await upgrade("s=1")).toMatch(/^HTTP\/1.1 429 /);
  });
  it("QA finding 2: more than 16 KB before the 101 closes the upgrade", async () => {
    await up("ann");
    c.inst.removeAllListeners("upgrade");
    c.inst.on("upgrade", () => { /* never answers */ });
    const closed = await new Promise<boolean>((res) => {
      const s = connect(c.port, "127.0.0.1", () => { s.write(`GET /ws HTTP/1.1\r\nhost: ann.${DOMAIN}\r\nconnection: Upgrade\r\nupgrade: echo\r\n\r\n`); s.write(Buffer.alloc(20 * 1024, 1)); });
      s.on("error", () => {}); s.on("close", () => res(true)); setTimeout(() => res(false), 1500);
    });
    expect(closed).toBe(true);
  });
});
