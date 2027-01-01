// #199 audit (Q128, "peer-turn taint scoped to the turn", the follow-up to D82/D81): one test per criterion of the issue; a
// criterion that holds is a plain `it`, a gap is an `it.fails` whose title starts "GAP:". Criteria, from GAPS.md's row:
//   headline: a peer turn no longer taints the whole agent (its owner turns keep their gated tools meanwhile);
//   (1) a fresh provider session, never resumed or stored as the agent's;
//   (2) no provider or platform tools except `still_working`;
//   (3) peerdm, remote DM and net room text never reaches a non-peer turn's added context, recall or read_room;
//   (4) tests: an untainted owner turn beside a peer turn, and a marker that never leaks.
// End to end over two real instances and a real pairing (B's side driven through its peer link, as c3-peer-dm.test.ts does).
// The restricted CLI's `--no-session-persistence` and the asker-side / mirror stores are checked in their source.
// Author: [automapal-orcie-be-4]
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqliteSharedAgents } from "../../src/adapters/sqlite-shared-agents.js";
import { ownerSession } from "../../test-support/browser-auth.js";

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const src = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const MARK = "qz199mark";

let dirs: string[] = []; let servers: RunningServer[] = [];
const j = (r: Response) => r.json() as Promise<any>;
async function instance(name: string) {
  const dir = mkdtempSync(join(tmpdir(), "orcie-d199-")); dirs.push(dir);
  const srv = await startServer({ port: 0, dataDir: dir, testLogin: true, instanceName: name, peerTimers: false, peer: { host: "127.0.0.1", port: 0 } });
  servers.push(srv);
  const { cookie, csrf } = await ownerSession(srv.url, dir, true);
  const call = (method: string, path: string, body?: unknown) =>
    fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const get = async (path: string) => j(await call("GET", path));
  const bearer = () => ({ authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` });
  const turns = async () => (await j(await fetch(`${srv.url}/api/test/turns`, { headers: bearer() }))).turns as any[];
  const ctl = (path: string, body: unknown) => fetch(`${srv.url}${path}`, { method: "POST", headers: { "content-type": "application/json", ...bearer() }, body: JSON.stringify(body) });
  return { srv, dir, call, get, turns, ctl };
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
const msgs = async (x: I, cid: string) => (await x.get(`/api/conversations/${cid}/messages`)).messages as any[];

/** A shares "Ada" with B; B sends DMs on its own link and collects A's answers. */
async function setup() {
  const a = await instance("Alpha"), b = await instance("Beta");
  const { aToB, bToA } = await pair(a, b);
  const created = await j(await a.call("POST", "/api/agents", { name: "Ada", providerId: "fake", profile: { role: "Researcher" } }));
  const ada = created.id as string;
  const ownDm = ((await a.get("/api/agents")).agents as any[]).find((x) => x.id === ada).dmId as string;
  expect((await a.call("PUT", `/api/peers/${aToB}/shared-agents/${ada}`, {})).status).toBe(200);
  const s = openSqliteSharedAgents(a.dir, "default"); const ref = s.share(aToB, ada)!.ref; s.close();
  const got: Array<{ t: string; dmId: string; text?: string }> = [];
  for (const t of ["agent.reply", "agent.refused"]) b.srv.peers.register(t, (ctx) => { got.push({ t, ...(ctx.frame as any) }); });
  const dm = (text: string) => { const dmId = randomUUID(); expect(b.srv.peers.sendFrame(bToA, "agent.dm", { ref, dmId, text })).toBe(true); return dmId; };
  const answer = async (dmId: string) => { await until(() => got.some((g) => g.dmId === dmId)); return got.find((g) => g.dmId === dmId)!; };
  const peerDm = () => a.srv.store.conversations().find((c) => c.kind === "peerdm" && a.srv.store.peerDmOf(c.id)?.agentId === ada)!.id;
  let n = 0;
  /** One owner turn in Ada's own DM, optionally scripted; returns its recorded provider turn once its reply is in. */
  const ownerTurn = async (text: string, tools?: Array<{ name: string; args: Record<string, unknown> }>) => {
    const reply = `owner done ${++n}`;
    if (tools) expect((await a.ctl("/api/test/script", { replies: [{ text: reply, tools }], agentId: ada })).status).toBeLessThan(300);
    expect((await a.call("POST", `/api/conversations/${ownDm}/messages`, { text, clientMessageId: `o${n}` })).status).toBeLessThan(300);
    await until(async () => (await msgs(a, ownDm)).some((m) => m.senderRole === "agent" && m.text === (tools ? reply : `echo: ${text}`)));
    return (await a.turns()).find((t) => t.prompt.includes(text));
  };
  return { a, b, ada, ownDm, got, dm, answer, peerDm, ownerTurn };
}

describe("#199 audit: a peer turn's taint is scoped to the turn", () => {
  it("headline + (4a): an owner turn beside a held peer turn keeps its gated tool and is untainted; the peer reply stays tainted", async () => {
    const { a, ownDm, got, dm, answer, peerDm, ownerTurn } = await setup();
    expect((await a.ctl("/api/test/block", {})).status).toBeLessThan(300);
    const id = dm(`peer asks ${MARK}`);
    await until(async () => (await a.turns()).some((t) => t.prompt.includes(MARK)));
    const own = await ownerTurn("owner asks beside", [{ name: "remember", args: { text: "owner note" } }]);
    expect(got.some((g) => g.dmId === id)).toBe(false); // the peer turn was still running
    expect(own.restricted).not.toBe(true);
    expect(own.toolResults).toEqual([expect.objectContaining({ name: "remember", ok: true })]);
    expect((await msgs(a, ownDm)).filter((m) => m.senderRole === "agent").every((m) => m.tainted !== true)).toBe(true);
    await a.ctl("/api/test/release", {});
    expect(await answer(id)).toMatchObject({ t: "agent.reply", dmId: id });
    expect((await msgs(a, peerDm())).filter((m) => m.senderRole === "agent").every((m) => m.tainted === true)).toBe(true);
  });

  it("(1) every peer turn starts a fresh session; no owner turn resumes a peer turn's session, before or after it; the CLI keeps no transcript", async () => {
    const { a, dm, answer, ownerTurn } = await setup();
    const first = await ownerTurn("owner first");
    await answer(dm("peer one"));
    await answer(dm("peer two"));
    const second = await ownerTurn("owner second");
    const peer = (await a.turns()).filter((t) => t.prompt.includes("peer one") || t.prompt.includes("peer two"));
    expect(peer).toHaveLength(2);
    for (const t of peer) expect(t.sessionIn).toBeNull(); // never resumed, not even by the next peer turn
    const peerOut = new Set(peer.map((t) => t.sessionOut));
    expect(peerOut.size).toBe(2);
    expect(peerOut.has(first.sessionOut)).toBe(false);
    expect(second.sessionIn).toBe(first.sessionOut); // the owner DM resumes its own session, never the peer's
    expect(src("packages/agent/src/claude.ts")).toMatch(/"--no-session-persistence"/);
    expect(src("packages/server/src/domain/conversation-router.ts")).toMatch(/if \(rt !== undefined\) \{ \/\* a restricted turn's session is never kept \*\/ \}/);
  });

  it("(2) a peer turn runs restricted with no web or browser, and only still_working is offered: every other platform tool is refused", async () => {
    const { a, dm, answer } = await setup();
    const tools = [{ name: "remember", args: { text: "PEER-NOTE" } }, { name: "recall", args: { query: "plan" } }, { name: "read_room", args: { to: "owner" } },
      { name: "send_message", args: { to: "owner", text: "PEER-SENT" } }, { name: "list_rooms", args: {} }];
    expect((await a.ctl("/api/test/script", { replies: [{ text: "peer done", tools }] })).status).toBeLessThan(300);
    expect(await answer(dm("peer tools"))).toMatchObject({ t: "agent.reply", text: "peer done" });
    const t = (await a.turns()).find((x) => x.prompt.includes("peer tools"));
    expect(t).toMatchObject({ restricted: true, web: false, browser: false });
    expect((t.toolResults as any[]).map((r) => [r.name, r.ok])).toEqual(tools.map((x) => [x.name, false]));
    expect(src("packages/server/src/adapters/http/server.ts")).toMatch(/kind === "peerdm" \? \{ tools: \["still_working"\], tainted: true \}/);
  });

  it("(3) the peer's text never reaches an owner turn's prompt, system text, recall or read_room; remote DMs and mirrors are outside the agent's reach too", async () => {
    const { a, dm, answer, peerDm, ownerTurn } = await setup();
    await answer(dm(`the secret word is ${MARK}`));
    const cid = peerDm();
    expect(JSON.stringify(await msgs(a, cid))).toContain(MARK); // it is stored, in the peerdm conversation
    const own = await ownerTurn("owner looks", [{ name: "recall", args: { query: MARK } }, { name: "read_room", args: { conversationId: cid } }]);
    expect(own.prompt).not.toContain(MARK);
    expect(own.system ?? "").not.toContain(MARK);
    const [recall, read] = own.toolResults as any[];
    expect(recall).toMatchObject({ name: "recall", ok: true });
    expect(String(recall.out)).not.toContain(MARK);
    expect(read).toMatchObject({ name: "read_room", ok: false }); // the peerdm conversation is not one the agent's turns can read
    expect(String(read.out)).not.toContain(MARK);
    // The asker side keeps its DMs in their own table, never in messages; a mirror room is never in the agent's conversation list.
    expect(src("packages/server/src/adapters/sqlite-remote-dms.ts")).toMatch(/CREATE TABLE IF NOT EXISTS remote_dms/);
    expect(src("packages/server/src/adapters/sqlite-memory.ts")).toMatch(/Read-only: never part of conversationIds, so send, recall and search do not reach them/);
  });

  it("(4b) a marker from a peer never leaks clean: every line on the instance carrying it is tainted, and none is in the owner's DM", async () => {
    const { a, ownDm, dm, answer, ownerTurn } = await setup();
    expect((await a.ctl("/api/test/script", { replies: [{ text: `I heard ${MARK}` }] })).status).toBeLessThan(300);
    expect(await answer(dm(`remember ${MARK}`))).toMatchObject({ t: "agent.reply", text: `I heard ${MARK}` });
    await ownerTurn("owner after");
    const carrying = [];
    for (const c of a.srv.store.conversations()) for (const m of await msgs(a, c.id)) if (String(m.text).includes(MARK)) carrying.push(m);
    expect(carrying.length).toBe(2); // the peer's message and the agent's reply
    expect(carrying.every((m) => m.tainted === true)).toBe(true);
    expect(JSON.stringify(await msgs(a, ownDm))).not.toContain(MARK);
  });
});
