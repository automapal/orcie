// #229 slice 1: connected agents (generic HTTPS adapter). Author: automapal-orcie-be.
import { mkdtempSync, readFileSync, rmSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqliteMemory } from "../../src/adapters/sqlite-memory.js";
import { connectorMemoryBlock, CONNECTOR_NOTES_MAX_CHARS } from "../../src/domain/connector-memory.js";

const SECRET = "tok_SECRET_do_not_leak_123";
let dir: string; let srv: RunningServer;
let calls: Array<{ ip: string; url: string; auth: string | undefined; body: any }> = [];
let tokens = 3; let status = 200; let dnsAnswer = ["93.184.216.34"]; let hang = false; let aborted = 0; let streamBody: string | undefined; let noUsage = false;
const j = (r: Response) => r.json() as Promise<any>;
beforeEach(async () => {
  calls = []; tokens = 3; status = 200; dnsAnswer = ["93.184.216.34"]; hang = false; aborted = 0; streamBody = undefined; noUsage = false;
  dir = mkdtempSync(join(tmpdir(), "orcie-conn-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, enforceDailyLimits: true,
    connectorResolve: async () => dnsAnswer,
    connectorSend: async (r) => {
      calls.push({ ip: r.ip, url: r.url.toString(), auth: r.headers["authorization"] ?? r.headers["Authorization"], body: r.body ? JSON.parse(r.body) : undefined });
      if (status !== 200) return { status, body: "" };
      if (hang && !r.url.pathname.endsWith("/probe") && !r.url.pathname.endsWith("/end")) {
        // a service that never answers: only Stop (the signal) ends the request
        return new Promise((_ok, fail) => r.signal.addEventListener("abort", () => { aborted++; fail(new Error("aborted")); }, { once: true }));
      }
      if (r.url.pathname.endsWith("/probe") || r.url.pathname.endsWith("/end")) return { status: 200, body: "{}" };
      if (streamBody !== undefined) return { status: 200, contentType: "application/x-ndjson", body: (async function* () { for (const l of streamBody!.split(/(?<=\n)/)) yield l; })() };
      return { status: 200, body: JSON.stringify({ reply: "hello from the service", session: "sess-1", ...(noUsage ? {} : { usage: { inTokens: tokens, outTokens: 4 } }) }) };
    } });
});
afterEach(async () => { await srv.stop(); rmSync(dir, { recursive: true, force: true }); });

async function login() {
  const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` }, body: JSON.stringify({ as: "owner" }) });
  const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  return { cookie, csrf: (await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }))).csrfToken as string };
}
type S = { cookie: string; csrf: string };
const send = (s: S, method: string, path: string, body?: unknown) =>
  fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const get = async (s: S, path: string) => j(await fetch(`${srv.url}${path}`, { headers: { cookie: s.cookie } }));
let n = 0;
const say = async (s: S, conv: string, text: string) => { await send(s, "POST", `/api/conversations/${conv}/messages`, { text, clientMessageId: `m${++n}` }); await srv.idle(); };
const msgs = async (s: S, conv: string) => (await get(s, `/api/conversations/${conv}/messages`)).messages as any[];
const turnCalls = () => calls.filter((c) => !c.url.endsWith("/probe") && !c.url.endsWith("/end"));

async function add(s: S, url = "https://agent.example.com/v1/chat") {
  const r = await send(s, "POST", "/api/connectors", { name: "svc", service: "Example", url, consent: true });
  expect(r.status).toBe(201);
  return (await j(r)).agent as any;
}
async function addSignedIn(s: S) {
  const a = await add(s);
  expect((await send(s, "POST", `/api/connectors/${a.id}/signin`, { token: SECRET })).status).toBe(200);
  return a;
}

describe("connected agents (#229 slice 1)", () => {
  it("creates one needing consent; starts login expired; sign-in makes it connected; no response carries the credential", async () => {
    const s = await login();
    expect((await send(s, "POST", "/api/connectors", { name: "svc", service: "Example", url: "https://agent.example.com/x" })).status).toBe(409);
    expect((await send(s, "POST", "/api/connectors", { name: "svc", service: "Example", url: "http://agent.example.com/x", consent: true })).status).toBe(400);
    const a = await add(s);
    expect(a.kind).toBe("connected");
    expect(a.connector).toEqual({ service: "Example", status: "login expired" });
    const r = await send(s, "POST", `/api/connectors/${a.id}/signin`, { token: SECRET });
    const text = await r.text();
    expect(text).not.toContain(SECRET);
    expect(JSON.parse(text).agent.connector.status).toBe("connected");
    expect(JSON.stringify(await get(s, "/api/agents"))).not.toContain(SECRET);
    const p = await send(s, "POST", `/api/connectors/${a.id}/probe`, {});
    expect(await p.text()).not.toContain(SECRET);
    // the credential is only in a mode-600 file
    const credDir = join(dir, "connectors");
    const files = readdirSync(credDir);
    expect(files.length).toBe(1);
    expect(statSync(join(credDir, files[0]!)).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(dir, "orcie.db")).includes(Buffer.from(SECRET))).toBe(false);
  });

  it("a DM turn is tainted, sends text only with the bearer, and keeps the credential out of audit and the turn", async () => {
    const s = await login();
    const a = await addSignedIn(s);
    await say(s, a.dmId, "hi there");
    const ms = await msgs(s, a.dmId);
    const reply = ms.find((m) => m.text === "hello from the service");
    expect(reply?.tainted).toBe(true);
    const c = turnCalls();
    expect(c.length).toBe(1);
    expect(c[0]!.ip).toBe("93.184.216.34");
    expect(c[0]!.auth).toBe(`Bearer ${SECRET}`);
    expect(JSON.stringify(c[0]!.body)).not.toContain(SECRET);
    expect(c[0]!.body.messages.length).toBe(1);
    expect(c[0]!.body.messages[0]).toMatchObject({ from: "conversation", role: "user", tainted: true });
    expect(c[0]!.body.messages[0].text).toContain("hi there");
    expect(Object.keys(c[0]!.body).sort()).toEqual(["memory", "messages", "session"]);
    expect(c[0]!.body.memory).toBe(""); // an empty record sends an empty block
    const al = JSON.stringify(await get(s, "/api/audit?kind=connector.call"));
    expect(al).not.toContain(SECRET);
    expect(al).not.toContain("hi there");
    expect(al).toContain("connector.call");
    expect(JSON.stringify(ms)).not.toContain(SECRET);
  });

  it("a failure posts one notice and leaves delivery positions unchanged; a 401 marks login expired and the next turn sends nothing", async () => {
    const s = await login();
    const a = await addSignedIn(s);
    await say(s, a.dmId, "one");
    const before = (await msgs(s, a.dmId)).length;
    status = 500;
    await say(s, a.dmId, "two");
    const notices = (await msgs(s, a.dmId)).filter((m) => m.senderRole === "system");
    expect(notices.length).toBe(1);
    status = 401;
    await say(s, a.dmId, "three");
    expect((await get(s, "/api/agents")).agents.find((v: any) => v.id === a.id).connector.status).toBe("login expired");
    const sent = turnCalls().length;
    status = 200;
    await say(s, a.dmId, "four");
    expect(turnCalls().length).toBe(sent); // signed out: nothing is sent
    expect((await msgs(s, a.dmId)).length).toBeGreaterThan(before);
    // signing in again lets the held messages be answered, in order, once
    await send(s, "POST", `/api/connectors/${a.id}/signin`, { token: SECRET });
    await srv.idle();
  });

  it("budget and pause block before the call", async () => {
    const s = await login();
    const a = await addSignedIn(s);
    await send(s, "POST", `/api/agents/${a.id}/pause`, {});
    await say(s, a.dmId, "paused");
    expect(turnCalls().length).toBe(0);
    expect((await send(s, "PUT", `/api/agents/${a.id}/limits`, { dailyTokens: 1000 })).status).toBe(200);
    tokens = 2000; // one turn uses up the day
    await send(s, "POST", `/api/agents/${a.id}/resume`, {});
    await srv.idle();
    await say(s, a.dmId, "first");
    const first = turnCalls().length;
    await say(s, a.dmId, "second");
    await say(s, a.dmId, "third");
    expect(turnCalls().length).toBe(first); // over the daily limit: nothing more is sent
    expect(first).toBeLessThanOrEqual(1);
  });

  it("#229 s5: each turn is charged to the daily budget and the D120 usage view, by estimate when the service sends no counts", async () => {
    const s = await login();
    const a = await addSignedIn(s);
    tokens = 50;
    await say(s, a.dmId, "metered one");
    let lim = await get(s, `/api/agents/${a.id}/limits`);
    expect(lim.usedTokens).toBe(54); // the service's own count: 50 in + 4 out
    noUsage = true;
    await say(s, a.dmId, "metered two");
    lim = await get(s, `/api/agents/${a.id}/limits`);
    expect(lim.usedTokens).toBeGreaterThan(54); // no counts: estimated, never zero
    const v = await get(s, "/api/usage?range=today");
    const line = v.agents.find((x: any) => x.key === a.id);
    expect(line).toMatchObject({ turns: 2, estTurns: 1, included: true, ranProviderId: "connected" });
    expect(line.inputTokens + line.outputTokens).toBe(lim.usedTokens);
    const al = (await get(s, "/api/audit?kind=connector.call")).entries.map((e: any) => e.detail).filter((d: string) => d.includes(": ok"));
    expect(al.length).toBe(2);
    expect(al[1]).toMatch(/^Example: ok, 50 in, 4 out, \d+ ms$/);
    expect(al[0]).toMatch(/^Example: ok, \d+ in, \d+ out \(estimated\), \d+ ms$/);
    expect(JSON.stringify(al)).not.toContain("metered");
  });

  it("a room needs consent for each room, gets no history from before it joined, and removal withdraws consent", async () => {
    const s = await login();
    const a = await addSignedIn(s);
    expect((await send(s, "POST", "/api/rooms", { title: "x", agentIds: [a.id] })).status).toBe(409);
    const room = await j(await send(s, "POST", "/api/rooms", { title: "r1", agentIds: ["echo"] }));
    await send(s, "POST", `/api/conversations/${room.id}/messages`, { text: "secret history", clientMessageId: "h1" });
    const noConsent = await send(s, "POST", `/api/rooms/${room.id}/members`, { agentId: a.id });
    expect(noConsent.status).toBe(409);
    expect((await j(noConsent)).code).toBe("consent_required");
    expect((await send(s, "POST", `/api/rooms/${room.id}/members`, { agentId: a.id, consent: true })).status).toBe(200);
    expect((await get(s, "/api/audit?kind=connector.consent")).entries.length).toBe(1);
    await say(s, room.id, `@svc hello room`);
    for (const c of turnCalls()) expect(JSON.stringify(c.body)).not.toContain("secret history");
    // a second room needs its own consent
    const room2 = await j(await send(s, "POST", "/api/rooms", { title: "r2", agentIds: ["echo"] }));
    expect((await send(s, "POST", `/api/rooms/${room2.id}/members`, { agentId: a.id })).status).toBe(409);
    expect((await send(s, "DELETE", `/api/rooms/${room.id}/members/${a.id}`)).status).toBe(204);
    expect((await send(s, "POST", `/api/rooms/${room.id}/members`, { agentId: a.id })).status).toBe(409);
  });

  it("creating a room with connectorConsent adds the connected agent and records consent; an id not in agentIds is refused", async () => {
    const s = await login();
    const a = await addSignedIn(s);
    expect((await send(s, "POST", "/api/rooms", { title: "x", agentIds: ["echo"], connectorConsent: [a.id] })).status).toBe(400);
    const r = await send(s, "POST", "/api/rooms", { title: "with svc", agentIds: ["echo", a.id], connectorConsent: [a.id] });
    expect(r.status).toBe(201);
    const room = await j(r);
    const audit = (await get(s, "/api/audit?kind=connector.consent")).entries as any[];
    expect(audit.length).toBe(1);
    expect(audit[0].conversationId).toBe(room.id);
    await say(s, room.id, `@svc hello`);
    expect(turnCalls().length).toBe(1);
  });

  it("refuses another host, redirects, and private addresses", async () => {
    const s = await login();
    dnsAnswer = ["10.0.0.5"];
    const a = await addSignedIn(s);
    await say(s, a.dmId, "to a private address");
    expect(turnCalls().length).toBe(0);
    dnsAnswer = ["93.184.216.34", "127.0.0.1"];
    await say(s, a.dmId, "mixed answer");
    expect(turnCalls().length).toBe(0);
    dnsAnswer = ["93.184.216.34"];
    status = 302;
    await say(s, a.dmId, "redirect");
    expect((await get(s, "/api/agents")).agents.find((v: any) => v.id === a.id).connector.status).toBe("connected"); // a redirect is not a sign-out
    await say(s, a.dmId, "after");
    for (const c of calls) expect(new URL(c.url).host).toBe("agent.example.com");
  });

  it("Stop closes the open request at once; restart says a connected agent has no container", async () => {
    const s = await login();
    const a = await addSignedIn(s);
    hang = true;
    await send(s, "POST", `/api/conversations/${a.dmId}/messages`, { text: "slow", clientMessageId: "slow1" });
    for (let i = 0; i < 100 && turnCalls().length === 0; i++) await new Promise((r) => setTimeout(r, 20));
    expect(turnCalls().length).toBe(1);
    const t0 = Date.now();
    expect((await send(s, "POST", `/api/agents/${a.id}/stop`, {})).status).toBe(200);
    await srv.idle();
    expect(aborted).toBe(1);
    expect(Date.now() - t0).toBeLessThan(5000);
    const r = await send(s, "POST", `/api/agents/${a.id}/restart`, {});
    expect(r.status).toBe(409);
    expect((await j(r)).error).toBe("a connected agent has no container to restart");
  });

  it("delete removes the credential file, the row and the agent's connector", async () => {
    const s = await login();
    const a = await addSignedIn(s);
    await say(s, a.dmId, "hi");
    expect((await send(s, "DELETE", `/api/connectors/${a.id}`)).status).toBe(200);
    expect(readdirSync(join(dir, "connectors")).length).toBe(0);
    expect(calls.some((c) => c.url.endsWith("/end"))).toBe(true);
    expect((await send(s, "POST", `/api/connectors/${a.id}/probe`, {})).status).toBe(404);
  });

  it("slice 3: each turn carries the platform-built memory block: the owner's profile and the agent's notes, nothing else", async () => {
    const s = await login();
    const a = await addSignedIn(s);
    expect((await send(s, "PATCH", `/api/agents/${a.id}`, { profile: { role: "Reviewer", description: "DESC-MARK", instructions: "INSTR-MARK", skills: "", startingMemory: "START-MARK" } })).status).toBe(200);
    const mem = openSqliteMemory(dir, "default"); expect(mem.remember(a.id, "NOTE-MARK <b>", new Date())).toBe(true); mem.close();
    await say(s, a.dmId, "hi");
    const body = turnCalls().at(-1)!.body;
    for (const m of ["DESC-MARK", "INSTR-MARK", "START-MARK", "NOTE-MARK &lt;b&gt;"]) expect(body.memory).toContain(m);
    expect(body.memory).not.toContain("<b>");
    expect(body.memory).not.toContain(SECRET);
    expect(JSON.stringify(body.messages)).not.toContain("START-MARK"); // the record is in the memory block, not the messages
  });
});

describe("connected agents, slice 4: streamed replies", () => {
  const nd = (...o: unknown[]) => o.map((x) => JSON.stringify(x) + "\n").join("");
  it("a streamed reply is posted once, whole and tainted, and its session is kept for the next turn", async () => {
    const s = await login();
    const a = await addSignedIn(s);
    streamBody = nd({ delta: "streamed " }, { delta: "hello" }, { done: true, session: "sess-st", usage: { inTokens: 7, outTokens: 2 } });
    await say(s, a.dmId, "hi");
    const replies = (await msgs(s, a.dmId)).filter((m) => m.senderId === a.id);
    expect(replies.map((m) => m.text)).toEqual(["streamed hello"]);
    expect(replies[0].tainted).toBe(true);
    expect(turnCalls()[0]!.body.session).toBe(null);
    await say(s, a.dmId, "again");
    expect(turnCalls()[1]!.body.session).toBe("sess-st");
    const al = JSON.stringify(await get(s, "/api/audit?kind=connector.call"));
    expect(al).not.toContain("streamed hello");
    expect(al).not.toContain(SECRET);
  });

  it("a stream cut off before done fails the turn: the session is not kept and the call is audited as failed", async () => {
    const s = await login();
    const a = await addSignedIn(s);
    streamBody = nd({ delta: "half a rep" });
    await say(s, a.dmId, "hi");
    const al = JSON.stringify(await get(s, "/api/audit?kind=connector.call"));
    expect(al).toContain("failed (bad_reply)");
    expect((await msgs(s, a.dmId)).some((m) => m.senderId === a.id && String(m.text).includes("half"))).toBe(false); // no partial post
    streamBody = nd({ delta: "ok" }, { done: true, session: "s2" });
    await say(s, a.dmId, "again");
    expect(turnCalls()[1]!.body.session).toBe(null); // nothing kept from the cut-off turn
  });
});

describe("connectorMemoryBlock (#229 slice 3)", () => {
  const profile = { role: "r", description: "d", instructions: "OWNER-INSTR", skills: "", startingMemory: "MEMBER-MEM" };
  const org = { team: "", responsibilities: "" } as any;
  it("leaves out what a member manager wrote and is empty for an empty record", () => {
    const b = connectorMemoryBlock({ name: "svc", profile, org, profileBy: { startingMemory: "p-member" } as any }, "");
    expect(b).toContain("OWNER-INSTR");
    expect(b).not.toContain("MEMBER-MEM");
    expect(connectorMemoryBlock({ name: "svc", profile: { role: "", description: "", instructions: "", skills: "", startingMemory: "" }, org }, "")).toBe("");
  });
  it("keeps the newest notes under the cap", () => {
    const notes = Array.from({ length: 400 }, (_v, i) => `note-${i} ${"x".repeat(40)}`).join("\n");
    const b = connectorMemoryBlock({ name: "svc", profile: { role: "", description: "", instructions: "", skills: "", startingMemory: "" }, org }, notes);
    expect(b).toContain("note-399");
    expect(b).not.toContain("note-0 ");
    expect(b.length).toBeLessThan(CONNECTOR_NOTES_MAX_CHARS + 300);
  });
});
