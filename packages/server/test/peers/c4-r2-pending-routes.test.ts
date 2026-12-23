// C4 release 2 (2a) over real HTTP and a real pairing (contract #1263). Author: automapal-orcie-be-4.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { ownerSession } from "../../test-support/browser-auth.js";

let dirs: string[] = []; let servers: RunningServer[] = [];
const j = (r: Response) => r.json() as Promise<any>;
async function instance(name: string) {
  const dir = mkdtempSync(join(tmpdir(), "orcie-c4p-")); dirs.push(dir);
  const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, instanceName: name, peerTimers: false, peer: { host: "127.0.0.1", port: 0 } });
  servers.push(srv);
  const { cookie, csrf } = await ownerSession(srv.url, dir, true);
  const call = (method: string, path: string, body?: unknown) =>
    fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { srv, call, get: async (p: string) => j(await call("GET", p)) };
}
type I = Awaited<ReturnType<typeof instance>>;
beforeEach(() => { dirs = []; servers = []; });
afterEach(async () => { for (const s of servers) await s.stop(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const until = async (f: () => Promise<boolean> | boolean, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return; await new Promise((r) => setTimeout(r, 25)); } throw new Error("timeout"); };
const peersOf = async (x: I) => (await x.get("/api/peers")).peers as any[];
async function pair(a: I, b: I) {
  const code = await j(await a.call("POST", "/api/peers/codes", {}));
  await b.call("POST", "/api/peers/accept", { code: code.code });
  await until(async () => (await peersOf(a)).length === 1 && (await peersOf(a))[0].connected === true);
  const pa = (await peersOf(a))[0], pb = (await peersOf(b))[0];
  await a.call("POST", `/api/peers/${pa.id}/confirm`, { fingerprint: pa.fingerprint });
  await b.call("POST", `/api/peers/${pb.id}/confirm`, { fingerprint: pb.fingerprint });
  await until(async () => (await peersOf(a))[0].state === "active" && (await peersOf(b))[0].state === "active");
}
const mirrors = async (x: I) => ((await x.get("/api/conversations")).conversations as any[]).filter((c) => c.mirror);
const ALPHA = "alpha.user.orcie.automapal.com";

describe("C4 r2 pending routes", () => {
  it("validates the body: bad identifier before anything, bad body, unknown id", async () => {
    const a = await instance("Alpha");
    for (const identifier of ["Alpha.user.orcie.automapal.com", "https://alpha.user.orcie.automapal.com", "alpha.user.orcie.automapal.com:1", "x.example.com"]) {
      const r = await a.call("POST", "/api/peers/rooms/apply", { identifier, roomId: "r1" });
      expect(r.status).toBe(400); expect(await j(r)).toEqual({ error: "bad_identifier", code: "bad_identifier" });
    }
    const r = await a.call("POST", "/api/peers/rooms/apply", { identifier: ALPHA });
    expect(r.status).toBe(400); expect((await j(r)).code).toBe("bad_body");
    expect((await a.call("POST", "/api/peers/rooms/pending/1/answer", { accept: "yes" })).status).toBe(400);
    const nf = await a.call("POST", "/api/peers/rooms/pending/99/answer", { accept: true });
    expect(nf.status).toBe(404); expect(await j(nf)).toEqual({ error: "pending_not_found", code: "pending_not_found" });
    expect(await a.get("/api/peers/rooms/pending")).toEqual({ pending: [] });
  });
  it("an apply for an unknown room is 200 and leaves nothing pending; the 6th is rate_limited", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    await pair(a, b);
    for (let i = 0; i < 5; i++) expect((await b.call("POST", "/api/peers/rooms/apply", { identifier: ALPHA, roomId: `nope${i}` })).status).toBe(200);
    const r = await b.call("POST", "/api/peers/rooms/apply", { identifier: ALPHA, roomId: "nope6" });
    expect(r.status).toBe(429); expect((await j(r)).code).toBe("rate_limited");
    await new Promise((res) => setTimeout(res, 200));
    expect((await a.get("/api/peers/rooms/pending")).pending).toEqual([]);
  });
  it("an apply for a hosted room waits for the host; accept shares it and the guest gets the mirror; a second answer is 404", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    await pair(a, b);
    const rid = (await j(await a.call("POST", "/api/rooms", { title: "Design", agentIds: [] }))).id as string;
    expect((await b.call("POST", "/api/peers/rooms/apply", { identifier: ALPHA, roomId: rid })).status).toBe(200);
    await until(async () => ((await a.get("/api/peers/rooms/pending")).pending as any[]).length === 1);
    const item = (await a.get("/api/peers/rooms/pending")).pending[0];
    expect(item).toMatchObject({ kind: "apply", identifier: "beta.user.orcie.automapal.com", roomId: rid, title: "Design", org: "Beta", fingerprint: expect.stringMatching(/^[0-9a-f]{4}( [0-9a-f]{4}){5}$/) });
    expect((await a.call("POST", `/api/peers/rooms/pending/${item.id}/answer`, { accept: true })).status).toBe(200);
    expect((await a.get("/api/peers/rooms/pending")).pending).toEqual([]);
    await until(async () => (await mirrors(b)).length === 1);
    expect((await a.call("POST", `/api/peers/rooms/pending/${item.id}/answer`, { accept: true })).status).toBe(404);
  });
  it("decline shares nothing", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    await pair(a, b);
    const rid = (await j(await a.call("POST", "/api/rooms", { title: "Design", agentIds: [] }))).id as string;
    await b.call("POST", "/api/peers/rooms/apply", { identifier: ALPHA, roomId: rid });
    await until(async () => ((await a.get("/api/peers/rooms/pending")).pending as any[]).length === 1);
    const id = (await a.get("/api/peers/rooms/pending")).pending[0].id;
    expect((await a.call("POST", `/api/peers/rooms/pending/${id}/answer`, { accept: false })).status).toBe(200);
    await new Promise((res) => setTimeout(res, 300));
    expect(await mirrors(b)).toEqual([]);
  });
  it("the host sharing the room directly closes the open apply: the list, the count and the card go at once; no answer frame, a later answer is 404", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    await pair(a, b);
    const rid = (await j(await a.call("POST", "/api/rooms", { title: "Design", agentIds: [] }))).id as string;
    await b.call("POST", "/api/peers/rooms/apply", { identifier: ALPHA, roomId: rid });
    await until(async () => ((await a.get("/api/peers/rooms/pending")).pending as any[]).length === 1);
    const id = (await a.get("/api/peers/rooms/pending")).pending[0].id;
    const peer = (await peersOf(a))[0];
    expect((await a.call("POST", `/api/conversations/${rid}/peers`, { peerId: peer.id })).status).toBeLessThan(300);
    expect((await a.get("/api/peers/rooms/pending")).pending).toEqual([]);
    await until(async () => (await mirrors(b)).length === 1);
    expect((await a.call("POST", `/api/peers/rooms/pending/${id}/answer`, { accept: true })).status).toBe(404);
  });
});
