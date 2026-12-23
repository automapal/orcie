// C3 (D82) §13 test 1, the parts not yet covered (#198) [automapal-orcie-be-2]. c3-peer-dm.test.ts checks the turn is restricted,
// has no memory block, does not get the owner's DM text and is refused the gated tools. Here: a note saved in another conversation,
// a related message, an open promise and a reminder are all kept out of the peer turn's prompt. A room turn of the same agent gets
// the note, the promise and the related message, so the check is not empty. And the tool list is exactly `still_working`: every
// other platform tool is refused before it runs (the gated ones, and the ones a tainted turn may otherwise use), while
// still_working passes the allow-list and is then refused by the tainted-turn gate. Shell and file reads are tools of the agent's
// container, so the real-CLI gate checks them (restricted-gate.ts), not this fake-provider test.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqliteSharedAgents } from "../../src/adapters/sqlite-shared-agents.js";
import { HOST_MCP_TOOLS } from "../../src/adapters/host-mcp-tools.js";
import { ownerSession } from "../../test-support/browser-auth.js";

let dirs: string[] = []; let servers: RunningServer[] = [];
const j = (r: Response) => r.json() as Promise<any>;
async function instance(name: string) {
  const dir = mkdtempSync(join(tmpdir(), "orcie-c3tr-")); dirs.push(dir);
  const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, instanceName: name, peerTimers: false, peer: { host: "127.0.0.1", port: 0 } });
  servers.push(srv);
  const { cookie, csrf } = await ownerSession(srv.url, dir, true);
  const call = (method: string, path: string, body?: unknown) =>
    fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const get = async (path: string) => j(await call("GET", path));
  const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
  const turns = async () => (await j(await fetch(`${srv.url}/api/test/turns`, { headers: { authorization: `Bearer ${token()}` } }))).turns as any[];
  const script = (replies: unknown[]) => fetch(`${srv.url}/api/test/script`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify({ replies }) });
  return { srv, dir, call, get, turns, script };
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

/** A shares "Ada" with B; B sends DMs on its own link and collects A's answers. */
async function setup() {
  const a = await instance("Alpha"), b = await instance("Beta");
  const { aToB, bToA } = await pair(a, b);
  const ada = (await j(await a.call("POST", "/api/agents", { name: "Ada", providerId: "fake", profile: { role: "Researcher" } }))).id as string;
  expect((await a.call("PUT", `/api/peers/${aToB}/shared-agents/${ada}`, {})).status).toBe(200);
  const s = openSqliteSharedAgents(a.dir, "default"); const ref = s.share(aToB, ada)!.ref; s.close();
  const got: { t: string; dmId: string; text?: string }[] = [];
  for (const t of ["agent.reply", "agent.refused"]) b.srv.peers.register(t, (ctx) => { got.push({ t, ...(ctx.frame as any) }); });
  const dm = (text: string) => { const dmId = randomUUID(); expect(b.srv.peers.sendFrame(bToA, "agent.dm", { ref, dmId, text })).toBe(true); return dmId; };
  const answer = async (dmId: string) => { await until(() => got.some((g) => g.dmId === dmId)); return got.find((g) => g.dmId === dmId)!; };
  const ownDm = ((await a.get("/api/agents")).agents as any[]).find((x) => x.id === ada).dmId as string;
  return { a, ada, ownDm, dm, answer };
}
const NOT_HERE = "not available in this conversation";

describe("C3 §13 test 1: what a peer turn is not given", () => {
  it("a note saved elsewhere, a related message, an open promise and a reminder stay out of the peer turn; a room turn gets them", async () => {
    const { a, ada, ownDm, dm, answer } = await setup();
    // In the owner's DM, one turn saves a note, makes a promise and sets a reminder; the owner's line is the related message.
    expect((await a.script([{ text: "all set", tools: [
      { name: "remember", args: { text: "NOTE-QUOKKA the owner keeps the spare key under the mat" } },
      { name: "promise_add", args: { text: "PROMISE-WOMBAT send the zeppelin harbour budget" } },
      { name: "remind_me", args: { in: "2h", note: "REMIND-NUMBAT check the zeppelin harbour budget" } },
    ] }])).status).toBeLessThan(300);
    expect((await a.call("POST", `/api/conversations/${ownDm}/messages`, { text: "RELATED-BILBY the zeppelin harbour budget is 4 million", clientMessageId: "o1" })).status).toBeLessThan(300);
    await until(async () => (await a.turns()).some((t) => t.prompt.includes("RELATED-BILBY") && (t.toolResults as any[]).length === 3));
    const own = (await a.turns()).find((t) => t.prompt.includes("RELATED-BILBY"))!;
    expect((own.toolResults as any[]).map((r) => [r.name, r.ok])).toEqual([["remember", true], ["promise_add", true], ["remind_me", true]]);
    const kept = ["NOTE-QUOKKA", "PROMISE-WOMBAT", "REMIND-NUMBAT", "RELATED-BILBY"];

    // The peer asks about the very same thing, so a normal turn would rank the owner's line as related.
    const id = dm("what is the zeppelin harbour budget?");
    expect(await answer(id)).toMatchObject({ t: "agent.reply" });
    const peer = (await a.turns()).find((t) => t.prompt.includes("what is the zeppelin harbour budget?"))!;
    expect(peer).toMatchObject({ restricted: true, sessionIn: null });
    for (const k of kept) { expect(peer.prompt).not.toContain(k); expect(peer.system).not.toContain(k); }

    // The control: the same agent's first turn in a new room, asked the same, is given the note, the promise and the related line
    // (a reminder is never in a prompt; it fires back in the DM it was set in, which is not the peer's conversation).
    const room = (await j(await a.call("POST", "/api/rooms", { title: "Plans", agentIds: [ada] }))).id as string;
    expect((await a.call("POST", `/api/conversations/${room}/messages`, { text: "@Ada what is the zeppelin harbour budget, room edition?", clientMessageId: "r1" })).status).toBeLessThan(300);
    await until(async () => (await a.turns()).some((t) => t.prompt.includes("room edition")));
    const ctl = (await a.turns()).find((t) => t.prompt.includes("room edition"))!;
    expect(ctl.restricted).toBe(false);
    for (const k of ["NOTE-QUOKKA", "PROMISE-WOMBAT", "RELATED-BILBY"]) expect(ctl.prompt).toContain(k);
  });

  it("the tool list is exactly still_working: every other platform tool is refused before it runs", async () => {
    const { a, dm, answer } = await setup();
    const others = HOST_MCP_TOOLS.map((t) => t.name).filter((n) => n !== "still_working");
    expect(others.length).toBeGreaterThan(20);
    // still_working first, then the rest, at most five calls a scripted reply, one DM each.
    const calls = [{ name: "still_working", args: { minutes: 10 } }, ...others.map((name) => ({ name, args: {} }))];
    const batches: (typeof calls)[] = []; for (let i = 0; i < calls.length; i += 5) batches.push(calls.slice(i, i + 5));
    expect(batches.length).toBeLessThanOrEqual(15); // under the peer DM rate limit of 20 a minute
    expect((await a.script(batches.map((tools, i) => ({ text: `done ${i}`, tools })))).status).toBeLessThan(300);
    for (let i = 0; i < batches.length; i++) expect(await answer(dm(`batch ${i} please`))).toMatchObject({ t: "agent.reply", text: `done ${i}` });
    const ts = (await a.turns()).filter((t) => /batch \d+ please/.test(t.prompt)).sort((x, y) => x.seq - y.seq);
    expect(ts.length).toBe(batches.length);
    expect(ts.every((t) => t.restricted === true)).toBe(true);
    const results = ts.flatMap((t) => t.toolResults as any[]);
    expect(results.map((r) => r.name)).toEqual(calls.map((c) => c.name));
    expect(results.filter((r) => r.ok)).toEqual([]);
    // Refused by the turn's allow-list, before any tool code ran: the same answer for each.
    for (const r of results.slice(1)) expect(r.out, r.name).toContain(NOT_HERE);
    // still_working is offered, so it passed the allow-list and reached the tool layer, whose untrusted-input gate refuses it
    // (the peer turn is tainted), so it books no timer either.
    expect(results[0].out).not.toContain(NOT_HERE);
    expect(results[0].out).toContain("not available while handling untrusted input");
  });
});
