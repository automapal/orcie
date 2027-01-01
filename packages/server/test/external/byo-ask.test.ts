// byo-agents §9.4 [automapal-orcie-be-4]: POST /x/v1/ask, ask_owner for an external agent. The same parseAsk, limits and dedupe;
// approval is 400; the card is tainted. It reaches the task's creator when they have rights over the agent, else the owner; the
// answer names who gave it, is posted where the agent asked, and wakes only the asker. The runner forwards ask through its socket.
// (Test 5, the MCP tool, is in external-mcp.test.ts.) Written before the code.
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi, afterEach, beforeEach, describe, expect, it } from "vitest";
import { REQUEST_LIMITS } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import type { MemberNotification, NotificationChannel } from "../../src/ports.js";
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const TOOL = createRequire(import.meta.url).resolve("@orcie/tools/orcie-external");
let dir: string; let srv: RunningServer; let child: ChildProcess | undefined;
const sent: Array<{ personId: string; n: MemberNotification }> = [];
const spy: NotificationChannel = { id: "spy", label: "Spy", defaultOn: true, send: (to, n) => { sent.push({ personId: to.personId, n }); } };
const j = (r: Response) => r.json() as Promise<any>;
beforeEach(async () => {
  sent.length = 0;
  dir = mkdtempSync(join(tmpdir(), "orcie-ask-"));
  srv = await startServer({ port: 0, dataDir: join(dir, "data"), testLogin: true, external: { host: "127.0.0.1", port: 0 }, notificationChannels: [spy] });
});
afterEach(async () => { child?.kill(); child = undefined; await srv.stop(); rmSync(dir, { recursive: true, force: true }); });

const serviceToken = () => readFileSync(join(dir, "data", "service-token"), "utf8").trim();
type S = { cookie: string; csrf: string; id: string };
async function login(as: unknown = { as: "owner" }): Promise<S> {
  const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${serviceToken()}` }, body: JSON.stringify(as) });
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const me = await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }));
  return { cookie, csrf: me.csrfToken as string, id: me.personId as string };
}
const send = (s: S, method: string, path: string, body?: unknown) =>
  fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const get = async (s: S, path: string) => j(await fetch(`${srv.url}${path}`, { headers: { cookie: s.cookie } }));
const ctl = (path: string, body: unknown) => fetch(`${srv.url}${path}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${serviceToken()}` }, body: JSON.stringify(body) });
const x = (token: string, method: string, path: string, body?: unknown) =>
  fetch(`${srv.externalUrl!.replace(/\/x\/v1$/, "")}${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const ask = (token: string, body: Record<string, unknown>) => x(token, "POST", "/x/v1/ask", body);
const inboxIds = async (token: string) => ((await j(await x(token, "GET", "/x/v1/inbox"))).conversations as any[]).map((c) => c.conversationId as string);
const requests = async (s: S) => (await get(s, "/api/requests?state=all")).requests as any[];
async function hire(s: S, name = "far") {
  const r = await send(s, "POST", "/api/agents/external", { name });
  expect(r.status).toBe(201);
  return j(r) as Promise<{ agent: { id: string; dmId: string }; token: string }>;
}
/** An approved member with send rights in `rooms`, optionally made the manager of `manages` (D125; a hired external agent starts out of shared rooms, which a manager needs). */
async function member(owner: S, email: string, rooms: string[], manages?: string) {
  const p = await login({ as: "person", email });
  expect((await send(owner, "PATCH", `/api/people/${p.id}`, { state: "approved" })).status).toBe(200);
  expect((await send(owner, "PUT", `/api/people/${p.id}/access`, { role: "member", canSend: true, rooms })).status).toBe(200);
  if (manages) {
    expect((await send(owner, "PATCH", `/api/agents/${manages}`, { sharedRooms: true })).status).toBe(200);
    const first = await send(owner, "PATCH", `/api/agents/${manages}`, { org: { managerPerson: p.id } });
    const confirmAgents = first.status === 409 ? ((await j(first)).agents as Array<{ id: string }>).map((a) => a.id) : undefined;
    if (confirmAgents) expect((await send(owner, "PATCH", `/api/agents/${manages}`, { org: { managerPerson: p.id }, confirmAgents })).status).toBe(200);
    else expect(first.status).toBe(200);
  }
  return p;
}
const task = async (agentId: string, createdBy: string) => {
  const r = await ctl("/api/test/task", { agentId, createdBy, title: "Look into it", text: "please" });
  expect(r.status).toBe(201);
  expect((await j(r)).state).toBe("running");
};
const until = async (f: () => Promise<boolean>, ms = 30_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return; await new Promise((r) => setTimeout(r, 100)); } throw new Error("timed out"); };

describe("ask (byo-agents §9.4)", () => {
  it("1. approval is 400; decision, input and fyi are made tainted, each audited", async () => {
    const s = await login();
    const a = await hire(s);
    const dm = a.agent.dmId;
    const no = await ask(a.token, { conversationId: dm, kind: "approval", title: "Deploy", action: "deploy web" });
    expect(no.status).toBe(400);
    expect(await j(no)).toMatchObject({ code: "bad_body", error: expect.stringMatching(/cannot ask for an approval/) });
    const no2 = await ask(a.token, { conversationId: dm, kind: "approval", title: "Deploy" });
    expect(no2.status).toBe(400);
    expect((await j(no2)).error).toMatch(/cannot ask for an approval/);
    expect(await requests(s)).toEqual([]);
    const ids: number[] = [];
    for (const [kind, extra] of [["decision", { options: ["Red", "Blue"] }], ["input", { body: "which city?" }], ["fyi", { urgency: "high" }]] as const) {
      const r = await ask(a.token, { conversationId: dm, kind, title: `A ${kind}`, ...extra });
      expect(r.status).toBe(200);
      const b = await j(r);
      expect(b).toEqual({ requestId: expect.any(Number), state: kind === "fyi" ? "fyi" : "open" });
      ids.push(b.requestId);
    }
    const all = await requests(s);
    expect(all.map((r) => r.id).sort()).toEqual([...ids].sort());
    for (const r of all) expect(r).toMatchObject({ agentId: a.agent.id, conversationId: dm, tainted: true });
    const asked = ((await get(s, "/api/audit?kind=request.asked")).entries as any[]).map((e) => e.detail as string);
    expect(asked).toHaveLength(3);
    for (const d of asked) expect(d).toMatch(/tainted external$/);
    // Not a member of this conversation: 404, and nothing made.
    const other = await hire(s, "other");
    expect((await ask(a.token, { conversationId: other.agent.dmId, kind: "fyi", title: "x" })).status).toBe(404);
    // A bad body is 400 (unknown key, empty title).
    expect((await ask(a.token, { conversationId: dm, kind: "fyi", title: "x", extra: 1 })).status).toBe(400);
    expect((await ask(a.token, { conversationId: dm, kind: "fyi", title: "" })).status).toBe(400);
    expect(await requests(s)).toHaveLength(3);
  });

  it("2. a manager's task sends the card to the manager, a rightless member's to the owner; answeredBy and the posted line name the manager", async () => {
    const owner = await login();
    const a = await hire(owner, "far");
    const room = await j(await send(owner, "POST", "/api/rooms", { title: "Ops", agentIds: [a.agent.id] }));
    const mia = await member(owner, "mia@example.com", [room.id], a.agent.id);
    await task(a.agent.id, mia.id);
    const r = await j(await ask(a.token, { conversationId: room.id, kind: "decision", title: "Which colour?", options: ["Red", "Blue"] }));
    await until(async () => sent.length > 0, 5000);
    expect(sent.map((e) => e.personId)).toEqual([mia.id]);
    expect(sent[0]!.n.text).toContain(`#${r.requestId}`);
    const ans = await send(mia, "POST", `/api/requests/${r.requestId}/answer`, { option: 1 });
    expect(ans.status).toBe(200);
    expect((await j(ans)).answeredByMember).toBe(mia.id);
    const line = ((await get(owner, `/api/conversations/${room.id}/messages`)).messages as any[]).find((m) => String(m.text).startsWith(`[Answer to request #${r.requestId}`));
    expect(line).toMatchObject({ senderRole: "system", tainted: true, noticeReason: "request.answered", noticeParams: { id: r.requestId, noted: 1 } });
    expect(line.noticeParams.name).toMatch(/mia/i);
    expect(line.text).toContain("option 2");
    expect(line.text).toMatch(/\(answered by mia/i);

    // Another agent's task, made by a member with no rights over it: the owner gets the card, not the member.
    sent.length = 0;
    const b = await hire(owner, "near");
    const kit = await member(owner, "kit@example.com", []);
    await task(b.agent.id, kit.id);
    const r2 = await j(await ask(b.token, { conversationId: b.agent.dmId, kind: "input", title: "Which city?" }));
    await until(async () => sent.length > 0, 5000);
    expect(sent.map((e) => e.personId)).toEqual([owner.id]);
    expect((await send(owner, "POST", `/api/requests/${r2.requestId}/answer`, { text: "Lisbon" })).status).toBe(200);
    const line2 = ((await get(owner, `/api/conversations/${b.agent.dmId}/messages`)).messages as any[]).find((m) => String(m.text).startsWith(`[Answer to request #${r2.requestId}`));
    expect(line2.text).toContain("Lisbon");
    expect(line2.text).toMatch(/\(answered by /);
    expect(line2.text).not.toMatch(/kit/i);

    // A third agent with a manager, whose task a rightless member made: the owner gets the card, not the manager nor the member.
    sent.length = 0;
    const c = await hire(owner, "mid");
    const lee = await member(owner, "lee@example.com", [], c.agent.id);
    const kai = await member(owner, "kai@example.com", []);
    await task(c.agent.id, kai.id);
    const r3 = await j(await ask(c.token, { conversationId: c.agent.dmId, kind: "fyi", title: "FYI" }));
    expect(r3.requestId).toEqual(expect.any(Number));
    await until(async () => sent.length > 0, 5000);
    await srv.idle();
    expect(sent.map((e) => e.personId)).toEqual([owner.id]);
    expect(sent.map((e) => e.personId)).not.toContain(lee.id);
  });

  it("3. the answer is posted in the room it was asked from, wakes only the asker, and the asker's next claim holds it", async () => {
    const s = await login();
    const a = await hire(s, "far");
    const b = await hire(s, "near");
    const room = await j(await send(s, "POST", "/api/rooms", { title: "Ops", agentIds: [a.agent.id, b.agent.id] }));
    expect(await inboxIds(a.token)).not.toContain(room.id);
    expect(await inboxIds(b.token)).not.toContain(room.id);
    const r = await j(await ask(a.token, { conversationId: room.id, kind: "decision", title: "Ship it?", options: ["Yes", "No"] }));
    expect((await send(s, "POST", `/api/requests/${r.requestId}/answer`, { option: 0 })).status).toBe(200);
    await srv.idle();
    // Posted in the room, not the asker's DM.
    const inDm = ((await get(s, `/api/conversations/${a.agent.dmId}/messages`)).messages as any[]).filter((m) => String(m.text).startsWith("[Answer to request"));
    expect(inDm).toEqual([]);
    expect(await inboxIds(a.token)).toContain(room.id);
    expect(await inboxIds(b.token)).not.toContain(room.id);
    const c = await j(await x(a.token, "POST", "/x/v1/claim", { conversationId: room.id }));
    expect(c.claimId).toMatch(/^[0-9a-f]{32}$/);
    const got = (c.messages as any[]).find((m) => String(m.text).startsWith(`[Answer to request #${r.requestId}`));
    expect(got).toBeDefined();
    expect(got.text).toContain("option 1");
  });

  it("3b. a manager's answer to an ask from a room they cannot see goes to their DM with the agent, not the room (#1317)", async () => {
    const owner = await login();
    const a = await hire(owner, "far");
    const seen = await j(await send(owner, "POST", "/api/rooms", { title: "Ops", agentIds: [a.agent.id] }));
    const hidden = await j(await send(owner, "POST", "/api/rooms", { title: "Board", agentIds: [a.agent.id] }));
    const mia = await member(owner, "mia@example.com", [seen.id], a.agent.id);
    await task(a.agent.id, mia.id);
    const r = await j(await ask(a.token, { conversationId: hidden.id, kind: "input", title: "Which city?" }));
    expect((await send(mia, "POST", `/api/requests/${r.requestId}/answer`, { text: "Porto" })).status).toBe(200);
    await srv.idle();
    const answers = async (cid: string) => ((await get(owner, `/api/conversations/${cid}/messages`)).messages as any[]).filter((m) => String(m.text).startsWith(`[Answer to request #${r.requestId}`));
    expect(await answers(hidden.id)).toEqual([]);
    const dm = ((await get(mia, "/api/conversations")).conversations as any[]).find((c) => c.kind === "member-dm").id as string;
    const got = await answers(dm);
    expect(got).toHaveLength(1);
    expect(got[0].text).toContain("Porto");
    expect(await inboxIds(a.token)).toContain(dm);
  });

  it("3c. /ask refuses a live token (400), a claimId that is not an open claim here (404) and a stopped agent (423), each asking nothing", async () => {
    const s = await login();
    const a = await hire(s);
    const dm = a.agent.dmId;
    for (const body of [{ title: `see ${a.token}` }, { title: "t", body: `token ${a.token}` }, { title: "t", options: ["x", a.token] }]) {
      const r = await ask(a.token, { conversationId: dm, kind: "decision", options: ["A", "B"], ...body });
      expect(r.status).toBe(400);
      expect((await j(r)).code).toBe("contains_token");
    }
    const bad = await ask(a.token, { conversationId: dm, claimId: "0".repeat(32), kind: "fyi", title: "x" });
    expect(bad.status).toBe(404);
    expect((await j(bad)).code).toBe("not_found");
    // A real claim of another conversation is not one here.
    const room = await j(await send(s, "POST", "/api/rooms", { title: "Ops", agentIds: [a.agent.id] }));
    await send(s, "POST", `/api/conversations/${room.id}/messages`, { text: "hi", clientMessageId: "k1" });
    const cl = await j(await x(a.token, "POST", "/x/v1/claim", { conversationId: room.id }));
    expect(cl.claimId).toMatch(/^[0-9a-f]{32}$/);
    expect((await ask(a.token, { conversationId: dm, claimId: cl.claimId, kind: "fyi", title: "x" })).status).toBe(404);
    expect((await ask(a.token, { conversationId: room.id, claimId: cl.claimId, kind: "fyi", title: "under the claim" })).status).toBe(200);
    expect(await requests(s)).toHaveLength(1);
    // Once the reply closes it, the claim is no longer open.
    expect((await x(a.token, "POST", "/x/v1/reply", { conversationId: room.id, claimId: cl.claimId, text: "done" })).status).toBe(200);
    expect((await ask(a.token, { conversationId: room.id, claimId: cl.claimId, kind: "fyi", title: "after the claim" })).status).toBe(404);
    expect(await requests(s)).toHaveLength(1);
    expect((await send(s, "POST", `/api/agents/${a.agent.id}/pause`, {})).status).toBeLessThan(300);
    const stopped = await ask(a.token, { conversationId: dm, kind: "fyi", title: "while paused" });
    expect(stopped.status).toBe(423);
    expect((await j(stopped)).code).toBe("blocked");
    expect(await requests(s)).toHaveLength(1);
    const refused = ((await get(s, "/api/audit?kind=external.refused")).entries as any[]).map((e) => e.detail as string);
    expect(refused).toContain("ask while paused");
    expect(refused.filter((d) => d.includes("live agent token"))).toHaveLength(3);
  });

  it("4. the 11th open request is refused 429 limit (inputs: an fyi is also once a minute); the same title again is the same id", async () => {
    const s = await login();
    const a = await hire(s);
    const dm = a.agent.dmId;
    const ids: number[] = [];
    for (let i = 0; i < REQUEST_LIMITS.openPerAgent; i++) {
      const r = await ask(a.token, { conversationId: dm, kind: "input", title: `note ${i}` });
      expect(r.status).toBe(200);
      ids.push((await j(r)).requestId);
    }
    const again = await ask(a.token, { conversationId: dm, kind: "input", title: "note 3" });
    expect(again.status).toBe(200);
    expect((await j(again)).requestId).toBe(ids[3]);
    const over = await ask(a.token, { conversationId: dm, kind: "input", title: "one too many" });
    expect(over.status).toBe(429);
    expect((await j(over)).code).toBe("limit");
    expect(await requests(s)).toHaveLength(REQUEST_LIMITS.openPerAgent);
    expect(((await get(s, "/api/audit?kind=request.asked")).entries as any[])).toHaveLength(REQUEST_LIMITS.openPerAgent);
    expect(((await get(s, "/api/audit?kind=request.refused")).entries as any[]).map((e) => e.detail)).toEqual(["input limit"]);
  });

  it("6. a CLI turn asks through the runner's socket, under its claim, and never holds the token", async () => {
    const s = await login();
    const a = await hire(s);
    const dm = a.agent.dmId;
    const out = join(dir, "ask.log");
    const f = join(dir, "fake-claude.mjs");
    writeFileSync(f, `#!/usr/bin/env node
import { appendFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
let s = ""; for await (const c of process.stdin) s += c;
const conv = s.match(/conversation ([A-Za-z0-9_-]+)\\)/)[1];
const said = execFileSync(process.execPath, [${JSON.stringify(TOOL)}, "ask", conv, "decision", "Pick one", "--option", "A", "--option", "B"], { env: process.env }).toString().trim();
appendFileSync(${JSON.stringify(out)}, JSON.stringify({ said, token: !!process.env.ORCIE_TOKEN, socket: !!process.env.ORCIE_EXTERNAL_SOCKET && existsSync(process.env.ORCIE_EXTERNAL_SOCKET) }) + "\\n");
console.log(JSON.stringify({ type: "result", is_error: false, result: "asked", session_id: "sess-1" }));
`);
    chmodSync(f, 0o755);
    child = spawn(process.execPath, [TOOL, "run"], { env: { ...process.env, ORCIE_URL: srv.externalUrl!, ORCIE_TOKEN: a.token, ORCIE_AGENT_CMD: f, ORCIE_EXTERNAL_STATE: join(dir, "state") }, stdio: "ignore" });
    await send(s, "POST", `/api/conversations/${dm}/messages`, { text: "ask me", clientMessageId: "k1" });
    await until(async () => existsSync(out));
    const rec = JSON.parse(readFileSync(out, "utf8").trim().split("\n")[0]!);
    expect(rec.token).toBe(false);
    expect(rec.socket).toBe(true);
    const all = await requests(s);
    expect(all).toHaveLength(1);
    expect(rec.said).toBe(`request ${all[0].id}`);
    expect(all[0]).toMatchObject({ agentId: a.agent.id, conversationId: dm, kind: "decision", title: "Pick one", options: ["A", "B"], tainted: true });
  });
});

describe("the card's waiting-for-owner and offline states (#1631 gap 5) [automapal-orcie-fe-2]", () => {
  it("an open ask puts owner: true on the claim's typing card, the answer clears it; a goodbye from the only device marks it offline", async () => {
    const s = await login();
    const a = await hire(s);
    const dm = a.agent.dmId;
    const typing: any[] = [];
    srv.store.onEvent((_id, json) => { const e = JSON.parse(json); if (e.type === "typing" && e.conversationId === dm) typing.push(e); });
    await send(s, "POST", `/api/conversations/${dm}/messages`, { text: "hello", clientMessageId: "g5" });
    await srv.idle();
    const c = await j(await x(a.token, "POST", "/x/v1/claim", { conversationId: dm }));
    const work = () => x(a.token, "POST", "/x/v1/working", { conversationId: dm, on: true, claimId: c.claimId });
    expect((await work()).status).toBe(200);
    expect(typing.at(-1)).toMatchObject({ on: true, claimId: c.claimId });
    expect(typing.at(-1)).not.toHaveProperty("owner");
    expect(typing.at(-1)).not.toHaveProperty("waiting");
    const r = await j(await ask(a.token, { conversationId: dm, kind: "decision", title: "Ship it?", options: ["Yes", "No"] }));
    expect(typing.at(-1)).toMatchObject({ on: true, claimId: c.claimId, owner: true });
    // A renewal keeps it, and the sweep does not repeat it.
    expect((await work()).status).toBe(200);
    expect(typing.at(-1)).toMatchObject({ owner: true });
    const before = typing.length;
    await ctl("/api/test/clock", { advanceMs: 0 });
    expect(typing).toHaveLength(before);
    expect((await send(s, "POST", `/api/requests/${r.requestId}/answer`, { option: 0 })).status).toBe(200);
    await srv.idle();
    expect(typing.at(-1)).toMatchObject({ on: true, claimId: c.claimId });
    expect(typing.at(-1)).not.toHaveProperty("owner");
    expect(typing.at(-1)).not.toHaveProperty("waiting");
    // Offline: the agent's only device says goodbye; the next sweep marks the card, a new hello clears it.
    const dev = "0b6f2a4e-1c3d-4e5f-8a9b-0c1d2e3f4a5b";
    const hello = { deviceId: dev, deviceName: "studio", clientVersion: "1.4.0", adapters: [{ name: "codex", output: "codex-jsonl" }], capabilities: ["claim", "progress"] };
    expect((await x(a.token, "POST", "/x/v1/hello", hello)).status).toBe(200);
    expect((await x(a.token, "POST", "/x/v1/bye", { deviceId: dev, reason: "exit" })).status).toBe(204);
    await ctl("/api/test/clock", { advanceMs: 0 });
    expect(typing.at(-1)).toMatchObject({ on: true, claimId: c.claimId, offline: true });
    expect((await x(a.token, "POST", "/x/v1/hello", hello)).status).toBe(200);
    await ctl("/api/test/clock", { advanceMs: 0 });
    expect(typing.at(-1)).not.toHaveProperty("offline");
  });

  it("a bare client with no registered device is never offline: no hello, so no heartbeat to lose [automapal-orcie-be-2]", async () => {
    const s = await login();
    const a = await hire(s);
    const dm = a.agent.dmId;
    const typing: any[] = [];
    srv.store.onEvent((_id, json) => { const e = JSON.parse(json); if (e.type === "typing" && e.conversationId === dm) typing.push(e); });
    await send(s, "POST", `/api/conversations/${dm}/messages`, { text: "hello", clientMessageId: "g5n" });
    await srv.idle();
    const c = await j(await x(a.token, "POST", "/x/v1/claim", { conversationId: dm }));
    const work = () => x(a.token, "POST", "/x/v1/working", { conversationId: dm, on: true, claimId: c.claimId });
    expect((await work()).status).toBe(200);
    expect(typing.at(-1)).toMatchObject({ on: true, claimId: c.claimId });
    // The sweep, the owner-wait republish and a renewal each work the flags out again; none may call the device-less agent offline.
    await ctl("/api/test/clock", { advanceMs: 0 });
    expect((await ask(a.token, { conversationId: dm, kind: "decision", title: "Go?", options: ["Yes", "No"] })).status).toBe(200);
    expect(typing.at(-1)).toMatchObject({ on: true, claimId: c.claimId, owner: true });
    expect((await work()).status).toBe(200);
    await ctl("/api/test/clock", { advanceMs: 0 });
    expect(typing.length).toBeGreaterThan(2);
    for (const e of typing) expect(e).not.toHaveProperty("offline");
  });

  it("an fyi ask does not put owner on the card (nothing to answer)", async () => {
    const s = await login();
    const a = await hire(s);
    const dm = a.agent.dmId;
    const typing: any[] = [];
    srv.store.onEvent((_id, json) => { const e = JSON.parse(json); if (e.type === "typing" && e.conversationId === dm) typing.push(e); });
    await send(s, "POST", `/api/conversations/${dm}/messages`, { text: "hello", clientMessageId: "g5f" });
    await srv.idle();
    const c = await j(await x(a.token, "POST", "/x/v1/claim", { conversationId: dm }));
    const work = () => x(a.token, "POST", "/x/v1/working", { conversationId: dm, on: true, claimId: c.claimId });
    expect((await work()).status).toBe(200);
    expect((await ask(a.token, { conversationId: dm, kind: "fyi", title: "Deployed" })).status).toBe(200);
    await ctl("/api/test/clock", { advanceMs: 0 });
    expect((await work()).status).toBe(200);
    expect(typing.length).toBeGreaterThan(1);
    for (const e of typing) { expect(e).not.toHaveProperty("owner"); expect(e).not.toHaveProperty("waiting"); }
  });

  it("the session wait and the owner wait show together, on /working and on the republish an ask or its answer sends", async () => {
    const s = await login();
    const a = await hire(s);
    const dm = a.agent.dmId;
    const typing: any[] = [];
    srv.store.onEvent((_id, json) => { const e = JSON.parse(json); if (e.type === "typing" && e.conversationId === dm) typing.push(e); });
    await send(s, "POST", `/api/conversations/${dm}/messages`, { text: "hello", clientMessageId: "g5b1" });
    await srv.idle();
    const c = await j(await x(a.token, "POST", "/x/v1/claim", { conversationId: dm }));
    const wait = () => x(a.token, "POST", "/x/v1/working", { conversationId: dm, on: true, claimId: c.claimId, waiting: "session" });
    // One more message queues behind the claim while it waits for the session.
    await send(s, "POST", `/api/conversations/${dm}/messages`, { text: "and this", clientMessageId: "g5b2" });
    await srv.idle();
    expect((await wait()).status).toBe(200);
    expect(typing.at(-1)).toMatchObject({ on: true, claimId: c.claimId, waiting: "session", queued: 1 });
    expect(typing.at(-1)).not.toHaveProperty("owner");
    // The ask's republish keeps the session wait and its queue.
    const r = await j(await ask(a.token, { conversationId: dm, kind: "decision", title: "Which branch?", options: ["main", "next"] }));
    expect(typing.at(-1)).toMatchObject({ on: true, claimId: c.claimId, waiting: "session", queued: 1, owner: true });
    // A renewal still waiting keeps both.
    expect((await wait()).status).toBe(200);
    expect(typing.at(-1)).toMatchObject({ waiting: "session", queued: 1, owner: true });
    // The answer's republish drops only the owner wait; the answer is a line in the DM, so it queues behind the claim too.
    expect((await send(s, "POST", `/api/requests/${r.requestId}/answer`, { option: 0 })).status).toBe(200);
    await srv.idle();
    expect(typing.at(-1)).toMatchObject({ on: true, claimId: c.claimId, waiting: "session", queued: 2 });
    expect(typing.at(-1)).not.toHaveProperty("owner");
    // A renewal without waiting clears the session wait.
    expect((await x(a.token, "POST", "/x/v1/working", { conversationId: dm, on: true, claimId: c.claimId })).status).toBe(200);
    expect(typing.at(-1)).not.toHaveProperty("waiting");
  });
});
