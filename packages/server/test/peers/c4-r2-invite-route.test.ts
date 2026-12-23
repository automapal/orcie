// C4 release 2: the host invites a paired Orcie by identifier, POST /api/conversations/:id/orcies (design §3). Author: automapal-orcie-be-4.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { ownerSession } from "../../test-support/browser-auth.js";

let dirs: string[] = []; let servers: RunningServer[] = [];
const j = (r: Response) => r.json() as Promise<any>;
async function instance(name: string, nameHeld?: (n: string, k: Uint8Array) => Promise<boolean>) {
  const dir = mkdtempSync(join(tmpdir(), "orcie-c4p-")); dirs.push(dir);
  const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, instanceName: name, peerTimers: false, pendingSweepMs: 100, ...(nameHeld ? { nameHeld } : {}), peer: { host: "127.0.0.1", port: 0 } });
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
/** #198: an invite waits for the guest's owner; accepts it so the mirror is made. */
const acceptInvite = async (x: I) => {
  let id = 0;
  await until(async () => { const p = ((await x.get("/api/peers/rooms/pending")).pending as any[]).find((i) => i.kind === "invite"); if (p) id = p.id; return !!p; });
  expect((await x.call("POST", `/api/peers/rooms/pending/${id}/answer`, { accept: true })).status).toBe(200);
};
const ALPHA = "alpha.user.orcie.automapal.com";
const BETA = "beta.user.orcie.automapal.com";

describe("C4 r2 host invite by identifier", () => {
  it("a paired Orcie is invited by identifier: room.invite goes out and the guest gets the mirror", async () => {
    const a = await instance("Alpha", async () => true), b = await instance("Beta");
    await pair(a, b);
    const rid = (await j(await a.call("POST", "/api/rooms", { title: "Design", agentIds: [] }))).id as string;
    const r = await a.call("POST", `/api/conversations/${rid}/orcies`, { identifier: BETA });
    expect(r.status).toBe(200);
    await acceptInvite(b);
    await until(async () => (await mirrors(b)).length === 1);
    expect((await mirrors(b))[0].title).toBe("Design");
  });
  it("refuses a bad identifier with 400 before anything, and a bad body", async () => {
    const a = await instance("Alpha");
    const rid = (await j(await a.call("POST", "/api/rooms", { title: "Design", agentIds: [] }))).id as string;
    for (const identifier of ["Beta.user.orcie.automapal.com", "https://beta.user.orcie.automapal.com", "x.example.com"]) {
      const r = await a.call("POST", `/api/conversations/${rid}/orcies`, { identifier });
      expect(r.status).toBe(400); expect(await j(r)).toEqual({ error: "bad_identifier", code: "bad_identifier" });
    }
    const r = await a.call("POST", `/api/conversations/${rid}/orcies`, {});
    expect(r.status).toBe(400); expect((await j(r)).code).toBe("bad_body");
  });
  it("an Orcie that is not paired starts the pairing: 202, nothing shared yet (#198)", async () => {
    const a = await instance("Alpha");
    const rid = (await j(await a.call("POST", "/api/rooms", { title: "Design", agentIds: [] }))).id as string;
    const r = await a.call("POST", `/api/conversations/${rid}/orcies`, { identifier: BETA });
    expect(r.status).toBe(202); expect(await j(r)).toEqual({ status: "pairing", identifier: BETA });
    const st = await j(await a.call("GET", `/api/conversations/${rid}`));
    expect(st.invitesPending).toEqual([{ identifier: BETA, name: "beta", since: expect.any(String) }]);
    expect(st.sharedWith).toBeUndefined();
  });
  it("an unknown room is 404, and a second invite of the same Orcie is 409 already_shared", async () => {
    const a = await instance("Alpha", async () => true), b = await instance("Beta");
    await pair(a, b);
    expect((await a.call("POST", "/api/conversations/nope/orcies", { identifier: BETA })).status).toBe(404);
    const rid = (await j(await a.call("POST", "/api/rooms", { title: "Design", agentIds: [] }))).id as string;
    expect((await a.call("POST", `/api/conversations/${rid}/orcies`, { identifier: BETA })).status).toBe(200);
    const again = await a.call("POST", `/api/conversations/${rid}/orcies`, { identifier: BETA });
    expect(again.status).toBe(409); expect((await j(again)).code).toBe("already_shared");
  });
  it("a guest's mirror cannot invite onward", async () => {
    const a = await instance("Alpha", async () => true), b = await instance("Beta");
    await pair(a, b);
    const rid = (await j(await a.call("POST", "/api/rooms", { title: "Design", agentIds: [] }))).id as string;
    await a.call("POST", `/api/conversations/${rid}/orcies`, { identifier: BETA });
    await acceptInvite(b);
    await until(async () => (await mirrors(b)).length === 1);
    const mid = (await mirrors(b))[0].id as string;
    expect((await b.call("POST", `/api/conversations/${mid}/orcies`, { identifier: ALPHA })).status).toBe(404);
  });
  it("a name that now belongs to a different Orcie is refused 409 name_changed and nothing is sent", async () => {
    const seen: string[] = [];
    const a = await instance("Alpha", async (n) => { seen.push(n); return false; }), b = await instance("Beta");
    await pair(a, b);
    const rid = (await j(await a.call("POST", "/api/rooms", { title: "Design", agentIds: [] }))).id as string;
    const r = await a.call("POST", `/api/conversations/${rid}/orcies`, { identifier: BETA });
    expect(r.status).toBe(409); expect(await j(r)).toEqual({ error: "name_changed", code: "name_changed" });
    expect(seen).toEqual(["beta"]);
    await new Promise((res) => setTimeout(res, 200));
    expect(await mirrors(b)).toEqual([]);
  });
  it("an unreachable cloud refuses 409 name_unchecked, with no fallback to the stored name", async () => {
    const a = await instance("Alpha", async () => { throw new Error("cloud_unreachable"); }), b = await instance("Beta");
    await pair(a, b);
    const rid = (await j(await a.call("POST", "/api/rooms", { title: "Design", agentIds: [] }))).id as string;
    const r = await a.call("POST", `/api/conversations/${rid}/orcies`, { identifier: BETA });
    expect(r.status).toBe(409); expect(await j(r)).toEqual({ error: "name_unchecked", code: "name_unchecked" });
    await new Promise((res) => setTimeout(res, 200));
    expect(await mirrors(b)).toEqual([]);
  });
  it("a name that still holds goes through", async () => {
    const a = await instance("Alpha", async () => true), b = await instance("Beta");
    await pair(a, b);
    const rid = (await j(await a.call("POST", "/api/rooms", { title: "Design", agentIds: [] }))).id as string;
    expect((await a.call("POST", `/api/conversations/${rid}/orcies`, { identifier: BETA })).status).toBe(200);
    await acceptInvite(b);
    await until(async () => (await mirrors(b)).length === 1);
  });
  it("with no cloud to check the name, the invite fails closed: 409 name_unchecked, nothing sent", async () => {
    const a = await instance("Alpha"), b = await instance("Beta");
    await pair(a, b);
    const rid = (await j(await a.call("POST", "/api/rooms", { title: "Design", agentIds: [] }))).id as string;
    const r = await a.call("POST", `/api/conversations/${rid}/orcies`, { identifier: BETA });
    expect(r.status).toBe(409); expect(await j(r)).toEqual({ error: "name_unchecked", code: "name_unchecked" });
    await new Promise((res) => setTimeout(res, 200));
    expect(await mirrors(b)).toEqual([]);
  });
  it("an invite kept for an unpaired Orcie goes out once the pairing is active, and the guest gets the mirror (#198)", async () => {
    const a = await instance("Alpha", async () => true), b = await instance("Beta");
    const rid = (await j(await a.call("POST", "/api/rooms", { title: "Design", agentIds: [] }))).id as string;
    expect((await a.call("POST", `/api/conversations/${rid}/orcies`, { identifier: BETA })).status).toBe(202);
    expect(await mirrors(b)).toEqual([]);
    await pair(a, b);
    await acceptInvite(b);
    await until(async () => (await mirrors(b)).length === 1);
    expect((await mirrors(b))[0].title).toBe("Design");
  });
  it("a name that changes holder before the pairing is active: the kept invite is dropped, nothing is sent (#198)", async () => {
    let holds = true; const seen: string[] = [];
    const a = await instance("Alpha", async (n) => { seen.push(n); return holds; }), b = await instance("Beta");
    const rid = (await j(await a.call("POST", "/api/rooms", { title: "Design", agentIds: [] }))).id as string;
    expect((await a.call("POST", `/api/conversations/${rid}/orcies`, { identifier: BETA })).status).toBe(202);
    holds = false; // the name now belongs to someone else
    const before = seen.length;
    await pair(a, b);
    await until(() => seen.length > before); // the recheck ran at send time
    await new Promise((res) => setTimeout(res, 400)); // several sweeps: it must not come back
    expect(await mirrors(b)).toEqual([]);
    expect(((await b.get("/api/peers/rooms/pending")).pending as any[]).filter((i) => i.kind === "invite")).toEqual([]);
  });
});
