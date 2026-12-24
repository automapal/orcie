// D136: a home-network live view never sends input, even while the owner holds control from this computer (taking control is a
// secret route on the LAN, so a LAN session must not ride on a local take). Platform-neutral. Author: automapal-backend-dev-2.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import type { AgentContainers } from "../../src/domain/agent-containers.js";
import type { Ifaces } from "../../src/domain/lan-net.js";
import type { BrowserLiveStream } from "../../src/ports.js";
import { keyPath, ownerSession } from "../../test-support/browser-auth.js";
import { base32Decode, codeAt } from "../../src/domain/totp.js";

const IP = "192.168.1.20";
const FAKE: Ifaces = { eth0: [{ address: IP, netmask: "255.255.255.0", family: "IPv4", internal: false, cidr: `${IP}/24` }] };
const KEY = Buffer.from([4, 1, 0, 0, 0, 0, 0, 0x61]);
const HS = Buffer.concat([Buffer.from("RFB 003.008\n"), Buffer.from([1]), Buffer.from([1])]);
let dir = "", srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); });
const tick = (ms = 120) => new Promise((r) => setTimeout(r, ms));

function ws(url: string, headers: Record<string, string>): Promise<{ status: number; send(d: Buffer): void; sock?: Duplex }> {
  return new Promise((resolve) => {
    const c = { status: 0, send(_d: Buffer) {}, sock: undefined as Duplex | undefined };
    const req = request(url, { setHost: false, headers: { connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", "sec-websocket-protocol": "binary", ...headers } });
    req.on("response", (r) => { c.status = r.statusCode ?? 0; r.resume(); resolve(c); });
    req.on("upgrade", (r, sock) => {
      c.status = r.statusCode ?? 0; c.sock = sock; sock.on("data", () => undefined);
      c.send = (d) => { const k = Buffer.from([1, 2, 3, 4]); const m = Buffer.from(d); for (let i = 0; i < m.length; i++) m[i]! ^= k[i & 3]!; sock.write(Buffer.concat([Buffer.from([0x82, 0x80 | d.length]), k, m])); };
      resolve(c);
    });
    req.on("error", () => resolve(c));
    req.end();
  });
}

function lanLiveWorld() {
  const containers = {
    useBrowser: () => undefined, useProvider: () => undefined, useLimits: () => undefined, ensure: async () => undefined, stopBrowser: async () => undefined,
    browserControl: async () => ({ running: true, control: { holder: "agent", since: 1, pending: false }, session: 1 }),
    browserLive: async (): Promise<BrowserLiveStream> => ({ write: () => undefined, onData: (fn) => { fn(Buffer.from("RFB 003.008\n")); }, onEnd: () => undefined, close: () => undefined }),
    egressHold: async () => true,
  } as unknown as AgentContainers;
  return containers;
}
describe("D136 LAN live view without two-step", () => {
  it("an owner who never set up two-step gets the view-only live view on the LAN from the link alone (owner's decision), as HTTP does", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-lanlive2-"));
    const probe = createServer(); await new Promise<void>((ok) => probe.listen(0, "127.0.0.1", ok)); const port = (probe.address() as AddressInfo).port; await new Promise<void>((ok) => probe.close(() => ok()));
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, containers: lanLiveWorld(), browserAvailable: true, serverKeyPath: keyPath(), lan: { on: true, port, test: { ifaces: () => FAKE as never, listenOn: () => "127.0.0.1", sourceCheck: () => ({ ok: true }) } } });
    const local = await ownerSession(srv.url, dir, false);
    await fetch(`${srv.url}/api/agents`, { method: "POST", headers: { "content-type": "application/json", cookie: local.cookie, "x-csrf-token": local.csrf }, body: JSON.stringify({ name: "Cy", providerId: "fake", web: true, browser: true }) });
    const link = new URL((await (await fetch(`${srv.url}/api/local-signin/new?lan=1`, { method: "POST", headers: { authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` } })).json() as { link: string }).link);
    const sc = await new Promise<string>((ok, bad) => { const r = request({ host: "127.0.0.1", port, path: link.pathname + link.search, setHost: false, headers: { Host: `${IP}:${port}` } }, (res) => { res.resume(); ok(String(res.headers["set-cookie"]?.[0]).split(";")[0]!); }); r.on("error", bad); r.end(); });
    const c = await ws(`http://127.0.0.1:${port}/api/agents/cy/browser/live`, { Host: `${IP}:${port}`, origin: `http://${IP}:${port}`, cookie: sc });
    expect(c.status).toBe(101);
    c.sock?.destroy();
  });
});

describe("D136 LAN live view", () => {
  it("drops a LAN view's key presses while the owner holds control; the same press passes on the local view", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-lanlive-"));
    const st = { holder: "agent" as "agent" | "human", received: [] as Buffer[] };
    const containers = {
      useBrowser: () => undefined, useProvider: () => undefined, useLimits: () => undefined, ensure: async () => undefined, stopBrowser: async () => undefined,
      browserControl: async (_id: string, c: Record<string, unknown>) => {
        if (c["cmd"] === "take") st.holder = "human";
        return { running: true, control: { holder: st.holder, since: 1, pending: false }, session: 1 };
      },
      browserLive: async (): Promise<BrowserLiveStream> => ({ write: (d) => { st.received.push(Buffer.from(d)); }, onData: (fn) => { fn(Buffer.from("RFB 003.008\n")); }, onEnd: () => undefined, close: () => undefined }),
      egressHold: async () => true,
    } as unknown as AgentContainers;
    const probe = createServer(); await new Promise<void>((ok) => probe.listen(0, "127.0.0.1", ok)); const port = (probe.address() as AddressInfo).port; await new Promise<void>((ok) => probe.close(() => ok()));
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, containers, browserAvailable: true, serverKeyPath: keyPath(), lan: { on: true, port, test: { ifaces: () => FAKE as never, listenOn: () => "127.0.0.1", sourceCheck: () => ({ ok: true }) } } });
    const local = await ownerSession(srv.url, dir, false);
    // Two-step is set up on this computer (never over the LAN); the code is what the LAN session will have to pass.
    const h0 = { "content-type": "application/json", cookie: local.cookie, "x-csrf-token": local.csrf };
    const secret = (await (await fetch(`${srv.url}/api/2fa/enroll`, { method: "POST", headers: h0, body: "{}" })).json() as { secret: string }).secret;
    const conf = await fetch(`${srv.url}/api/2fa/confirm`, { method: "POST", headers: h0, body: JSON.stringify({ code: codeAt(base32Decode(secret), Math.floor(Date.now() / 30_000)) }) });
    expect(conf.status).toBe(200);
    local.cookie = (conf.headers.get("set-cookie") ?? "").split(";")[0] ?? local.cookie;
    local.csrf = (await (await fetch(`${srv.url}/api/session`, { headers: { cookie: local.cookie } })).json() as { csrfToken: string }).csrfToken;
    const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie: local.cookie, "x-csrf-token": local.csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    await call("POST", "/api/agents", { name: "Cy", providerId: "fake", web: true, browser: true });
    expect((await call("POST", "/api/agents/cy/browser/take", {})).status).toBe(200); // the owner takes control from this computer

    // The local view passes the key (control case: the filter is open while the owner holds control).
    const lv = await ws(`${srv.url}/api/agents/cy/browser/live`, { host: new URL(srv.url).host, origin: srv.url, cookie: local.cookie });
    expect(lv.status).toBe(101);
    lv.send(HS); lv.send(KEY); await tick();
    expect(st.received.some((b) => b.includes(KEY))).toBe(true);
    st.received.length = 0; lv.sock?.destroy(); await tick();

    // The LAN view: signed in by the one-time link, same agent, same held control; its key never reaches the browser.
    const link = new URL((await (await fetch(`${srv.url}/api/local-signin/new?lan=1`, { method: "POST", headers: { authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` } })).json() as { link: string }).link);
    const sc = await new Promise<string>((ok, bad) => { const r = request({ host: "127.0.0.1", port, path: link.pathname + link.search, setHost: false, headers: { Host: `${IP}:${port}` } }, (res) => { res.resume(); ok(String(res.headers["set-cookie"]?.[0]).split(";")[0]!); }); r.on("error", bad); r.end(); });
    const lanHdr = { Host: `${IP}:${port}`, origin: `http://${IP}:${port}`, cookie: sc };
    // A link-only session (no code yet) gets no live view: the home network asks for two-step on a WebSocket as on HTTP.
    expect((await ws(`http://127.0.0.1:${port}/api/agents/cy/browser/live`, lanHdr)).status).toBe(403);
    const lme = await new Promise<{ csrfToken: string }>((ok, bad) => { const r = request({ host: "127.0.0.1", port, path: "/api/session", setHost: false, headers: { Host: `${IP}:${port}`, Cookie: sc } }, (res) => { let b = ""; res.on("data", (d) => { b += d; }); res.on("end", () => ok(JSON.parse(b))); }); r.on("error", bad); r.end(); });
    const body = JSON.stringify({ code: codeAt(base32Decode(secret), Math.floor(Date.now() / 30_000) + 1) }); // the next step: the enrolling code is spent
    const vr = await new Promise<{ status: number; cookie: string }>((ok, bad) => { const r = request({ host: "127.0.0.1", port, path: "/api/2fa/verify", method: "POST", setHost: false, headers: { Host: `${IP}:${port}`, Cookie: sc, Origin: `http://${IP}:${port}`, "x-csrf-token": lme.csrfToken, "content-type": "application/json", "content-length": Buffer.byteLength(body) } }, (res) => { res.resume(); res.on("end", () => ok({ status: res.statusCode ?? 0, cookie: String(res.headers["set-cookie"]?.[0] ?? "").split(";")[0]! })); }); r.on("error", bad); r.end(body); });
    expect(vr.status).toBeLessThan(300);
    const lan = await ws(`http://127.0.0.1:${port}/api/agents/cy/browser/live`, { ...lanHdr, ...(vr.cookie ? { cookie: vr.cookie } : {}) });
    expect(lan.status).toBe(101);
    lan.send(HS); lan.send(KEY); await tick(250);
    expect(st.received.length).toBeGreaterThan(0); // the handshake went through
    expect(st.received.some((b) => b.includes(KEY))).toBe(false);
    lan.sock?.destroy();
  });
});
