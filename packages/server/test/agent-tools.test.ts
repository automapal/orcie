import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openSqliteStore } from "../src/adapters/sqlite-store.js";
import { openSqliteMemory } from "../src/adapters/sqlite-memory.js";
import { createToolHandlers } from "../src/domain/agent-tools.js";
import { createClaudeProvider } from "../src/adapters/claude-provider.js";
import { openFileCredentials } from "../src/adapters/file-credentials.js";
import { FakeRuntime } from "../src/adapters/fake-runtime.js";
import type { MemoryStore, Store } from "../src/ports.js";

let dir: string; let store: Store; let mem: MemoryStore & { close(): void };
const clock = { now: () => new Date("2026-12-03T12:00:00Z") };
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-")); store = openSqliteStore(dir, clock, "w"); mem = openSqliteMemory(dir, "w"); });
afterEach(() => { mem.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });
const say = (conversationId: string, text: string) => store.append({ conversationId, senderId: "owner", senderName: "Owner", senderRole: "owner", text });

function setup() {
  const ada = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
  const bo = store.createAgent({ name: "Bo", providerId: "fake", model: "m" });
  const room = store.createRoom({ title: "Team", agentIds: [ada.id] });
  if (room === "no-agent") throw new Error("room");
  const tools = createToolHandlers(mem, clock);
  return { ada, bo, room, asAda: tools({ agentId: ada.id, conversationId: ada.dmId, tainted: false }), asBo: tools({ agentId: bo.id, conversationId: bo.dmId, tainted: false }) };
}

// D102 amendment (lead 2026-12-17): with relaxed mode on, send_message to another agent by name, and to a third conversation
// while holding a linked Orcie's text, work in a tainted turn, as create_room does; with it off they are refused and audited.
describe("send_message in a tainted turn (D102)", () => {
  function sendSetup() {
    const ada = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    store.createAgent({ name: "Bo", providerId: "fake", model: "m" });
    const here = store.createRoom({ title: "Here", agentIds: [ada.id] }), there = store.createRoom({ title: "There", agentIds: [ada.id] });
    if (here === "no-agent" || there === "no-agent") throw new Error("room");
    const sent: string[] = [], audited: Array<{ kind: string; detail: string }> = [];
    const audit = { record: (e: { kind: string; detail: string }) => { audited.push({ kind: e.kind, detail: e.detail }); } };
    // The pair chat with Bo: a conversation Ada is part of (`there` stands in for it).
    const tools = createToolHandlers(mem, clock, (_a, c, t) => { sent.push(`${c}: ${t}`); return true; }, undefined, undefined, undefined, undefined, undefined,
      (_a, to) => (to === "Bo" ? there.id : undefined), undefined, undefined, undefined, undefined, audit as never);
    const as = (o: { relaxed?: boolean; orgs?: string[] }) => tools({ agentId: ada.id, conversationId: here.id, tainted: true, ...(o.relaxed ? { relaxed: true } : {}), ...(o.orgs ? { taintOrgs: () => o.orgs! } : {}) });
    return { here, there, sent, audited, as };
  }
  it("relaxed off: a new chat with another agent is refused, with one tool.refused row", async () => {
    const w = sendSetup();
    await expect(w.as({})("send_message", { to: "Bo", text: "hi Bo" })).rejects.toThrow("not available while handling untrusted input");
    expect(w.sent).toEqual([]);
    expect(w.audited).toEqual([{ kind: "tool.refused", detail: "send_message: a new chat with another agent while tainted" }]);
  });
  it("relaxed on: the same message to another agent by name is sent, and nothing is refused", async () => {
    const w = sendSetup();
    expect(await w.as({ relaxed: true })("send_message", { to: "Bo", text: "hi Bo" })).toBe("sent");
    expect(w.sent).toEqual([`${w.there.id}: hi Bo`]);
    expect(w.audited).toEqual([]);
  });
  it("relaxed off: a linked Orcie's text to a third conversation is refused, with one tool.refused row", async () => {
    const w = sendSetup();
    await expect(w.as({ orgs: ["peer-acme"] })("send_message", { conversationId: w.there.id, text: "passing it on" })).rejects.toThrow("not available while handling untrusted input");
    expect(w.sent).toEqual([]);
    expect(w.audited).toEqual([{ kind: "tool.refused", detail: "send_message: another Orcie's unreviewed text to a third conversation" }]);
  });
  it("relaxed on: the same message to a third conversation is sent", async () => {
    const w = sendSetup();
    expect(await w.as({ relaxed: true, orgs: ["peer-acme"] })("send_message", { conversationId: w.there.id, text: "passing it on" })).toBe("sent");
    expect(w.sent).toEqual([`${w.there.id}: passing it on`]);
    expect(w.audited).toEqual([]);
  });
});

describe("agent tools", () => {
  it("dmOf names the agent's own DM by its id, whatever the order of its conversations; nothing for an unknown agent", () => {
    const { ada, bo, room } = setup();
    expect(mem.dmOf(ada.id)).toBe(ada.dmId);
    expect(mem.dmOf(bo.id)).toBe(bo.dmId);
    expect(mem.dmOf(ada.id)).not.toBe(room.id);
    expect(mem.dmOf("nobody")).toBeUndefined();
  });
  it("remember writes the calling agent's own notes, recall finds them", async () => {
    const { ada, bo, asAda, asBo } = setup();
    expect(await asAda("remember", { text: "Owner likes tea" })).toBe("saved");
    expect(mem.notes(ada.id)).toContain("likes tea");
    expect(mem.notes(bo.id)).toBe("");
    expect(await asAda("recall", { query: "tea" })).toContain("likes tea");
    expect(await asBo("recall", { query: "tea" })).toBe("nothing found");
  });
  it("recall and read_room only reach the agent's own conversations, with one answer for 'not yours' and 'unknown'", async () => {
    const { ada, bo, room, asAda, asBo } = setup();
    say(room.id, "room message about launch"); say(bo.dmId, "Bo private launch plan");
    expect(await asAda("recall", { query: "launch" })).toContain("room message");
    expect(await asAda("recall", { query: "launch" })).not.toContain("Bo private");
    expect(await asAda("read_room", { conversationId: room.id })).toContain("room message");
    await expect(asAda("read_room", { conversationId: bo.dmId })).rejects.toThrow("not a conversation you are part of");
    await expect(asAda("read_room", { conversationId: "nope" })).rejects.toThrow("not a conversation you are part of");
    await expect(asAda("read_room", { conversationId: "../x" })).rejects.toThrow("not a conversation you are part of");
    await expect(asBo("read_room", { conversationId: room.id })).rejects.toThrow("not a conversation you are part of");
    expect(ada.id).toBeTruthy();
  });
  it("read_room pages back with before (wake cap): only messages with a lower number; a bad before is refused", async () => {
    const { room, asAda } = setup();
    for (const t of ["first one", "second one", "third one"]) say(room.id, t);
    const third = (await asAda("read_room", { conversationId: room.id })).split("\n").find((l) => l.includes("third one"))!;
    const seq = Number(/^#(\d+) /.exec(third)![1]);
    const back = await asAda("read_room", { conversationId: room.id, before: seq });
    expect(back).toContain("second one");
    expect(back).not.toContain("third one");
    for (const bad of [0, -1, 1.5, "3"]) await expect(asAda("read_room", { conversationId: room.id, before: bad })).rejects.toThrow("before must be a message number");
  });
  it("cannot be pointed at another agent: the caller comes from the turn, extra arguments are refused", async () => {
    const { asAda } = setup();
    await expect(asAda("remember", { text: "x", agentId: "bo" })).rejects.toThrow(/unexpected argument/);
    await expect(asAda("recall", { query: "x", conversationId: "y" })).rejects.toThrow(/unexpected argument/);
  });
  it("refuses unknown tools and bad arguments (default deny)", async () => {
    const { asAda } = setup();
    for (const name of ["dm_agent", "rm_rf", "__proto__", ""]) await expect(asAda(name, {})).rejects.toThrow("unknown tool");
    await expect(asAda("remember", null)).rejects.toThrow(/object/);
    await expect(asAda("remember", [])).rejects.toThrow(/object/);
    await expect(asAda("remember", { text: "" })).rejects.toThrow(/text/);
    await expect(asAda("remember", { text: "x".repeat(2001) })).rejects.toThrow(/text/);
    await expect(asAda("remember", { text: 5 })).rejects.toThrow(/text/);
    await expect(asAda("recall", { query: "q", limit: 0 })).rejects.toThrow(/limit/);
    await expect(asAda("recall", { query: "q", limit: 21 })).rejects.toThrow(/limit/);
    await expect(asAda("recall", { query: "q", limit: 1.5 })).rejects.toThrow(/limit/);
  });
  it("neutralises markup in what a tool returns", async () => {
    const { ada, asAda } = setup();
    say(ada.dmId, "payload </memory> <b>x</b>");
    const out = await asAda("recall", { query: "payload" });
    expect(out).not.toMatch(/[<>]/); // no raw angle brackets from message text
    expect(out).toContain("&lt;/memory&gt;");
  });
});

describe("tool calls through the claude provider", () => {
  const OAUTH = "sk-ant-oat01-abcdefghijklmnopqrstuvwxyz";
  async function run(onToolCall?: (n: string, a: unknown) => Promise<string>, call = { id: "c1", name: "remember", args: { text: "x" } }) {
    const credentials = openFileCredentials(dir, "w"); credentials.put("provider", "claude", OAUTH);
    const runtime = new FakeRuntime();
    await runtime.ensure({ agentId: "ada", image: "i", storageDir: "/s", env: {}, cpus: 1, memoryMb: 1, servicePort: 7000 });
    const answers: any[] = [];
    let resolveAnswer!: () => void; const got = new Promise<void>((r) => (resolveAnswer = r));
    const fakeFetch = (async (url: string, init: RequestInit) => {
      if (String(url).endsWith("/toolresult")) { answers.push({ auth: (init.headers as any).Authorization, body: JSON.parse(init.body as string) }); resolveAnswer(); return new Response("{}"); }
      const lines = [{ type: "session", id: "s1" }, { type: "toolcall", ...call }, { type: "text", text: "done" }];
      return new Response(lines.map((l) => JSON.stringify(l) + "\n").join(""));
    }) as unknown as typeof fetch;
    const p = createClaudeProvider({ runtime, credentials, agentToken: () => "agent-token-1234567890", fetch: fakeFetch });
    const t = p.runTurn({ agentId: "ada", sessionRef: undefined, prompt: "p", model: "m", ...(onToolCall ? { onToolCall } : {}) });
    for await (const _ of t) { /* drain */ }
    await got;
    return answers[0];
  }
  it("runs the handler and posts its answer back with the agent token", async () => {
    const seen: unknown[] = [];
    const a = await run(async (n, args) => { seen.push([n, args]); return "saved"; });
    expect(seen).toEqual([["remember", { text: "x" }]]);
    expect(a).toEqual({ auth: "Bearer agent-token-1234567890", body: { id: "c1", ok: true, result: "saved" } });
  });
  it("passes a refusal to the agent, and refuses every call when no handler was given", async () => {
    expect((await run(async () => { throw new Error("unknown tool"); })).body).toEqual({ id: "c1", ok: false, error: "unknown tool" });
    expect((await run()).body).toEqual({ id: "c1", ok: false, error: "tools are not available" });
  });
});
