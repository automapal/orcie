// C3 and C4 share one frame registry on the peer link: one handler per namespaced type, unknown types refused and audited,
// a failing handler costs the peer a bare `rejected` and the cause stays in the local audit.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";

let dirs: string[] = []; let servers: RunningServer[] = [];
const now = Date.parse("2026-12-04T12:00:00Z");
const clock = { now: () => new Date(now) };
const j = (r: Response) => r.json() as Promise<any>;
async function instance(name: string) {
  const dir = mkdtempSync(join(tmpdir(), "orcie-reg-")); dirs.push(dir);
  const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, clock, instanceName: name, peerTimers: false, peer: { host: "127.0.0.1", port: 0 } });
  servers.push(srv);
  const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` }, body: JSON.stringify({ as: "owner" }) });
  const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  const csrf = (await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }))).csrfToken as string;
  const call = (method: string, path: string, body?: unknown) => fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const get = async (path: string) => j(await call("GET", path));
  const audit = async (kind: string) => ((await get(`/api/audit?kind=${kind}`)).entries as any[]).map((e) => e.detail as string);
  return { srv, call, get, audit };
}
type I = Awaited<ReturnType<typeof instance>>;
beforeEach(() => { dirs = []; servers = []; });
afterEach(async () => { for (const s of servers) await s.stop(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const until = async (f: () => Promise<boolean> | boolean, ms = 30_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return; await new Promise((r) => setTimeout(r, 25)); } throw new Error("timed out"); };
const peersOf = async (x: I) => (await x.get("/api/peers")).peers as any[];

/** Two paired instances; `active` also has both owners confirm. Returns A's and B's ids for the other. */
async function pair(a: I, b: I, active = true) {
  const code = await j(await a.call("POST", "/api/peers/codes", {}));
  expect((await b.call("POST", "/api/peers/accept", { code: code.code })).status).toBe(200);
  await until(async () => (await peersOf(a)).length === 1 && (await peersOf(a))[0].connected === true);
  const pa = (await peersOf(a))[0], pb = (await peersOf(b))[0];
  if (active) {
    await a.call("POST", `/api/peers/${pa.id}/confirm`, { fingerprint: pa.fingerprint });
    await b.call("POST", `/api/peers/${pb.id}/confirm`, { fingerprint: pb.fingerprint });
    await until(async () => (await peersOf(a))[0].state === "active" && (await peersOf(b))[0].state === "active");
  }
  return { aToB: pa.id as string, bToA: pb.id as string };
}

describe("peer frame registry", { timeout: 60_000 }, () => {
  it("delivers a registered frame to its one handler with the pairing it came through", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const got: Array<{ peerId: string; frame: any }> = [];
    b.srv.peers.register("room.test", (c) => { got.push({ peerId: c.peerId, frame: c.frame }); });
    const { aToB, bToA } = await pair(a, b);
    expect(a.srv.peers.sendFrame(aToB, "room.test", { hello: "there", n: 2 })).toBe(true);
    await until(() => got.length === 1);
    expect(got[0]!.peerId).toBe(bToA);
    expect(got[0]!.frame).toMatchObject({ t: "room.test", hello: "there", n: 2 });
  });

  it("a second handler for a type throws, and a type must be namespaced so it can't shadow a built-in", async () => {
    const a = await instance("Alpha");
    a.srv.peers.register("room.test", () => undefined);
    expect(() => a.srv.peers.register("room.test", () => undefined)).toThrow(/already registered/);
    for (const bad of ["ping", "cut", "confirm", "address", "rejected", "hello", "Room.msg", "room.", ".msg", "room msg", "room.msg\n", "x".repeat(41) + ".y", ""]) {
      expect(() => a.srv.peers.register(bad, () => undefined), JSON.stringify(bad)).toThrow();
    }
  });

  it("a frame of a type nobody registered is refused and audited, never passed to a handler, and the link stays up", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const seen: string[] = [];
    b.srv.peers.register("room.known", (c) => { seen.push(String(c.frame["t"])); });
    const { aToB } = await pair(a, b);
    expect(a.srv.peers.sendFrame(aToB, "room.nobody", { x: 1 })).toBe(true);
    await until(async () => (await b.audit("peer.refused")).some((d) => d.includes("unknown type") && d.includes("room.nobody")));
    await until(async () => (await a.audit("peer.rejected")).some((d) => d.includes("room.nobody")));
    expect(seen).toEqual([]);
    expect(a.srv.peers.sendFrame(aToB, "room.known", {})).toBe(true);
    await until(() => seen.length === 1);
    expect((await peersOf(b))[0].connected).toBe(true);
  });

  it("a peer that keeps sending unknown frames loses the connection", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const { aToB } = await pair(a, b);
    for (let i = 0; i < 10; i++) a.srv.peers.sendFrame(aToB, "room.nobody", { i });
    await until(async () => (await peersOf(b))[0].connected === false);
  });

  it("a handler that throws or rejects costs the peer a bare rejection; the cause stays in the local audit and the link stays up", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const SECRET = "db password hunter2 at /home/x/.config";
    let ok = 0;
    b.srv.peers.register("room.boom", () => { throw new Error(SECRET); });
    b.srv.peers.register("room.async", async () => { throw new Error(SECRET); });
    b.srv.peers.register("room.fine", () => { ok++; });
    const { aToB } = await pair(a, b);
    a.srv.peers.sendFrame(aToB, "room.boom", {}); a.srv.peers.sendFrame(aToB, "room.async", {});
    await until(async () => (await b.audit("peer.handler_error")).length === 2);
    expect((await b.audit("peer.handler_error")).every((d) => d.includes(SECRET))).toBe(true);
    await until(async () => (await a.audit("peer.rejected")).length === 2);
    // The peer learns the type and nothing else: no message, no stack, no path.
    const aAudit = JSON.stringify(await a.audit("peer.rejected")) + JSON.stringify(await a.audit("peer.refused")) + JSON.stringify(await a.audit("peer.handler_error"));
    expect(aAudit).not.toContain("hunter2"); expect(aAudit).not.toContain("/home/x");
    expect((await a.audit("peer.refused")).filter((d) => d.includes("malformed"))).toEqual([]); // the rejection carried nothing but its type and reason
    a.srv.peers.sendFrame(aToB, "room.fine", {});
    await until(() => ok === 1);
    expect((await peersOf(a))[0].connected).toBe(true);
  });

  it("application frames are not delivered, in either direction, before both owners confirmed the pairing", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    let hits = 0;
    b.srv.peers.register("room.test", () => { hits++; });
    const { aToB } = await pair(a, b, false);
    expect(a.srv.peers.sendFrame(aToB, "room.test", {})).toBe(false); // the sender's own pairing is not active
    expect(hits).toBe(0);
  });

  it("sendFrame refuses a built-in or malformed type, and a peer with no session", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const { aToB } = await pair(a, b);
    for (const t of ["cut", "ping", "confirm", "address", "Room.x", "x"]) expect(a.srv.peers.sendFrame(aToB, t, {}), t).toBe(false);
    expect(a.srv.peers.sendFrame("nobody", "room.x", {})).toBe(false);
    // The type in the body can't override the one asked for, nor can seq or ts.
    let got: any;
    b.srv.peers.register("room.test", (c) => { got = c.frame; });
    expect(a.srv.peers.sendFrame(aToB, "room.test", { t: "cut", seq: 99, ts: 1, k: 1 })).toBe(true);
    await until(() => got !== undefined);
    expect(got).toMatchObject({ t: "room.test", k: 1 });
    expect((await peersOf(b))[0].state).toBe("active");
  });
});

describe("peer frame registry: failures and order (QA on 40a9ff2)", { timeout: 60_000 }, () => {
  it("a peer whose frames keep making a handler fail loses the connection, like one that sends unknown types", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    b.srv.peers.register("room.boom", () => { throw new Error("no"); });
    const { aToB } = await pair(a, b);
    for (let i = 0; i < 10; i++) a.srv.peers.sendFrame(aToB, "room.boom", { i });
    await until(async () => (await peersOf(b))[0].connected === false);
    expect((await b.audit("peer.handler_error")).length).toBeLessThanOrEqual(10);
  });

  it("frames from one peer are handled one at a time in arrival order, even when the first handler is slow", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const log: string[] = [];
    let running = 0, overlap = false;
    b.srv.peers.register("room.ordered", async (c) => {
      running++; if (running > 1) overlap = true;
      const n = Number(c.frame["n"]);
      log.push(`start ${n}`);
      await new Promise((r) => setTimeout(r, n === 1 ? 300 : 10));
      log.push(`end ${n}`);
      running--;
    });
    const { aToB } = await pair(a, b);
    for (const n of [1, 2, 3]) a.srv.peers.sendFrame(aToB, "room.ordered", { n });
    await until(() => log.length === 6);
    expect(log).toEqual(["start 1", "end 1", "start 2", "end 2", "start 3", "end 3"]);
    expect(overlap).toBe(false);
  });

  it("a failing frame does not stop the ones behind it", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const seen: number[] = [];
    b.srv.peers.register("room.mixed", async (c) => { const n = Number(c.frame["n"]); if (n === 1) throw new Error("first fails"); seen.push(n); });
    const { aToB } = await pair(a, b);
    for (const n of [1, 2, 3]) a.srv.peers.sendFrame(aToB, "room.mixed", { n });
    await until(() => seen.length === 2);
    expect(seen).toEqual([2, 3]);
  });

  it("a flood of frames behind a stuck handler closes the connection instead of queueing without end", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    let release!: () => void;
    b.srv.peers.register("room.stuck", () => new Promise<void>((r) => { release = r; }));
    const { aToB } = await pair(a, b);
    for (let i = 0; i < 80; i++) a.srv.peers.sendFrame(aToB, "room.stuck", { i });
    await until(async () => (await b.audit("peer.refused")).some((d) => d.includes("waiting behind a slow handler")));
    await until(async () => (await peersOf(b))[0].connected === false);
    release?.();
  });
});

describe("peer frame registry: a cut stops queued frames (QA on 1269833)", { timeout: 60_000 }, () => {
  it("a frame waiting behind a slow handler never runs once the owner has cut the pairing", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const ran: number[] = [];
    let release!: () => void;
    b.srv.peers.register("room.cutq", (c) => {
      const n = Number(c.frame["n"]); ran.push(n);
      if (n === 1) return new Promise<void>((r) => { release = r; });
    });
    const { aToB, bToA } = await pair(a, b);
    a.srv.peers.sendFrame(aToB, "room.cutq", { n: 1 });
    await until(() => ran.length === 1);
    a.srv.peers.sendFrame(aToB, "room.cutq", { n: 2 });
    await new Promise((r) => setTimeout(r, 100));
    expect((await b.call("DELETE", `/api/peers/${bToA}`)).status).toBe(204);
    release();
    await new Promise((r) => setTimeout(r, 300));
    expect(ran).toEqual([1]);
  });

  it("the state check alone stops a queued frame: pairing marked cut in the store, sessions untouched", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    const ran: number[] = [];
    let release!: () => void;
    b.srv.peers.register("room.cutstore", (c) => {
      const n = Number(c.frame["n"]); ran.push(n);
      if (n === 1) return new Promise<void>((r) => { release = r; });
    });
    const { aToB, bToA } = await pair(a, b);
    a.srv.peers.sendFrame(aToB, "room.cutstore", { n: 1 });
    await until(() => ran.length === 1);
    a.srv.peers.sendFrame(aToB, "room.cutstore", { n: 2 });
    await new Promise((r) => setTimeout(r, 100));
    b.srv.peersForTest!.markCutInStore(bToA);
    release();
    await new Promise((r) => setTimeout(r, 300));
    expect(ran).toEqual([1]);
  });
});
