// C3 (D82) part 3b, the asker side of a pairing's DM over two real instances: B's owner sends to an agent A shares through
// /api/peers/:id/agents/:ref/messages and reads A's reply or refusal back. [automapal-orcie-be]
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SHARED_AGENT_LIMITS } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqliteSharedAgents } from "../../src/adapters/sqlite-shared-agents.js";
import { ownerSession } from "../../test-support/browser-auth.js";

let dirs: string[] = []; let servers: RunningServer[] = [];
const j = (r: Response) => r.json() as Promise<any>;
async function instance(name: string, flag = true) {
  const dir = mkdtempSync(join(tmpdir(), "orcie-c3dm-")); dirs.push(dir);
  const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, instanceName: name, peerTimers: false, sharedAgents: flag, peer: { host: "127.0.0.1", port: 0 } });
  servers.push(srv);
  const { cookie, csrf } = await ownerSession(srv.url, dir, true);
  const call = (method: string, path: string, body?: unknown) =>
    fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const get = async (path: string) => j(await call("GET", path));
  const turns = async () => (await j(await fetch(`${srv.url}/api/test/turns`, { headers: { authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` } }))).turns as any[];
  const audit = async (kind: string) => ((await get(`/api/audit?kind=${kind}`)).entries as any[]).map((e) => e.detail as string);
  const ctl = (path: string, body: unknown) => fetch(`${srv.url}${path}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` }, body: JSON.stringify(body) });
  return { srv, dir, call, get, audit, turns, ctl };
}
type I = Awaited<ReturnType<typeof instance>>;
beforeEach(() => { dirs = []; servers = []; });
afterEach(async () => { for (const s of servers) await s.stop(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); });
const until = async (f: () => Promise<boolean> | boolean, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return; await new Promise((r) => setTimeout(r, 25)); } throw new Error("timed out"); };
const peersOf = async (x: I) => (await x.get("/api/peers")).peers as any[];
async function pair(a: I, b: I) {
  const code = await j(await a.call("POST", "/api/peers/codes", {}));
  expect((await b.call("POST", "/api/peers/accept", { code: code.code })).status).toBe(200);
  await until(async () => (await peersOf(a)).length === 1 && (await peersOf(a))[0].connected === true);
  const pa = (await peersOf(a))[0], pb = (await peersOf(b))[0];
  await a.call("POST", `/api/peers/${pa.id}/confirm`, { fingerprint: pa.fingerprint });
  await b.call("POST", `/api/peers/${pb.id}/confirm`, { fingerprint: pb.fingerprint });
  await until(async () => (await peersOf(a))[0].state === "active" && (await peersOf(b))[0].state === "active");
  return { aToB: pa.id as string, bToA: pb.id as string };
}

async function setup(flagB = true) {
  const a = await instance("Alpha"), b = await instance("Beta", flagB);
  const { aToB, bToA } = await pair(a, b);
  const ada = (await j(await a.call("POST", "/api/agents", { name: "Ada", providerId: "fake", profile: { role: "Researcher" } }))).id as string;
  expect((await a.call("PUT", `/api/peers/${aToB}/shared-agents/${ada}`, {})).status).toBe(200);
  const s = openSqliteSharedAgents(a.dir, "default"); const ref = s.share(aToB, ada)!.ref; s.close();
  const url = (p = bToA, r = ref) => `/api/peers/${p}/agents/${r}/messages`;
  return { a, b, aToB, bToA, ada, ref, url };
}

describe("C3 part 3b: the asker side of a pairing's DM", () => {
  it("sends, gets the reply on the same dmId, and lists the thread", async () => {
    const { b, url } = await setup();
    const r = await b.call("POST", url(), { text: "hello Ada" });
    expect(r.status).toBe(202);
    const { dmId } = await j(r);
    await until(async () => ((await b.get(url())).messages as any[]).length === 2);
    const m = (await b.get(url())).messages as any[];
    expect(m.map((x) => [x.dmId, x.from, x.text, x.state])).toEqual([[dmId, "me", "hello Ada", "answered"], [dmId, "agent", "echo: hello Ada", "answered"]]);
    expect((await b.audit("peer.dm_sent")).join(" ")).not.toContain("hello");
  });

  it("is 404 with the flag off, for a bad ref or an unknown peer, and 400/413 for bad bodies", async () => {
    const off = await setup(false);
    expect((await off.b.call("POST", off.url(), { text: "x" })).status).toBe(404);
    expect((await off.b.call("GET", off.url())).status).toBe(404);
    const { b, url, bToA } = await setup();
    expect((await b.call("POST", url("nope"), { text: "x" })).status).toBe(404);
    expect((await b.call("POST", url(bToA, "bad ref"), { text: "x" })).status).toBe(404);
    expect((await b.call("POST", url(), { text: "" })).status).toBe(400);
    expect((await b.call("POST", url(), { text: "x", extra: 1 })).status).toBe(400);
    expect((await b.call("POST", url(), { text: "x".repeat(9000) })).status).toBe(413);
  });

  it("an unshared ref comes back refused not_shared; a slow-down after 20 a minute", async () => {
    const { b, url, bToA } = await setup();
    const { dmId } = await j(await b.call("POST", url(bToA, "zzzzzzzzzzzz"), { text: "x" }));
    expect(dmId).toBeTruthy();
    await until(async () => ((await b.get(url(bToA, "zzzzzzzzzzzz"))).messages as any[])[0]?.state === "refused");
    expect(((await b.get(url(bToA, "zzzzzzzzzzzz"))).messages as any[])[0].reason).toBe("not_shared");
    let last = 202;
    for (let i = 0; i < 21 && last === 202; i++) last = (await b.call("POST", url(bToA, "zzzzzzzzzzzz"), { text: "x" })).status;
    expect(last).toBe(429);
  });

  it("C3 test 12 [automapal-orcie-be-3]: sending while the link is down is 409 peer_offline and stores nothing as sent", async () => {
    const { a, b, url } = await setup();
    await a.srv.stop(); servers = servers.filter((s) => s !== a.srv); // A goes away; the pairing stays active on B
    await until(async () => (await peersOf(b))[0].connected === false);
    expect((await peersOf(b))[0].state).toBe("active");
    const r = await b.call("POST", url(), { text: "anyone there?" });
    expect(r.status).toBe(409);
    expect((await j(r)).code).toBe("peer_offline");
    expect((await b.get(url())).messages).toEqual([]);
    expect(await b.audit("peer.dm_sent")).toEqual([]);
  });

  it("lists the pairing's conversation on the owner side", async () => {
    const { a, b, ada, url } = await setup();
    await b.call("POST", url(), { text: "hi" });
    await until(async () => ((await a.get(`/api/agents/${ada}/peer-conversations`)).conversations as any[]).length === 1);
    const c = ((await a.get(`/api/agents/${ada}/peer-conversations`)).conversations as any[])[0];
    expect(c).toMatchObject({ peerName: "Beta" });
    expect(typeof c.conversationId).toBe("string");
    expect((await a.call("GET", "/api/agents/nope/peer-conversations")).status).toBe(404);
  });
});
