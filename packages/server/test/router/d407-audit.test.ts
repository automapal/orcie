// #407 acceptance audit [automapal-orcie-fe-4]: "Agents with sense". One test per criterion and per "done when" line of the issue.
// A criterion that holds is a plain `it`; a gap would be an `it.fails` with the reason. Owner #468 (D146, 2026-12-18) later removed
// criterion 3's 30-message backstop ("no loop guard"), so that test checks the amended rule: nothing pauses the chat, and no
// `room.replies_paused` notice is posted. The HTTP and overview side of criterion 4 is in test/agent/agent-activity.test.ts
// ("#407 NO_REPLY rate") and apps/web/test/agents/agents-overview.test.tsx (the #407 sense line, en and zh-CN).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AGENT_RUN_SENSE, createRouter, type Router } from "../../src/domain/conversation-router.js";
import { wakeNote } from "../../src/domain/turns.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { createToolHandlers } from "../../src/domain/agent-tools.js";
import { lastMessageText } from "../../src/adapters/fake-provider.js";
import { openSqliteStore } from "../../src/adapters/sqlite-store.js";
import { openSqliteMemory } from "../../src/adapters/sqlite-memory.js";
import { openSqliteSessions } from "../../src/adapters/sqlite-sessions.js";
import { openSqliteAudit } from "../../src/adapters/sqlite-audit.js";
import { openSqliteDelivery } from "../../src/adapters/sqlite-delivery.js";
import type { AiProvider, SessionRef, Store, TurnEvent } from "../../src/ports.js";

type Call = { agentId: string; prompt: string };
type Reply = (c: Call & { last: string }) => string;

let dir: string; let n = 0; let store: Store; let router: Router; let calls: Call[]; let reply: Reply; let closeAll: () => void;
const clock = { now: () => new Date(Date.UTC(2026, 11, 20, 10, 0, n++)) };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "orcie-d407-")); n = 0; calls = []; reply = () => "NO_REPLY";
  store = openSqliteStore(dir, clock, "w");
  const memory = openSqliteMemory(dir, "w"), sessions = openSqliteSessions(dir, "w"), delivery = openSqliteDelivery(dir, "w"), audit = openSqliteAudit(dir, "w");
  let s = 0;
  const provider: AiProvider = {
    id: "scripted", signIn: async () => {}, checkLogin: async () => "ok",
    runTurn(input: { agentId: string; sessionRef: SessionRef | undefined; prompt: string }) {
      const c = { agentId: input.agentId, prompt: input.prompt };
      calls.push(c);
      return {
        session: Promise.resolve(input.sessionRef ?? { providerId: "scripted", value: `s${++s}` }),
        // Past 60 turns the script goes quiet, so a regression fails the test instead of hanging it.
        async *[Symbol.asyncIterator](): AsyncGenerator<TurnEvent> { yield { type: "text", text: calls.length > 60 ? "NO_REPLY" : reply({ ...c, last: lastMessageText(c.prompt) }) }; },
      };
    },
  } as AiProvider;
  const providers = createProviderRegistry(); providers.register(provider);
  const tools = createToolHandlers(memory, clock, (a, c, t) => router.post(a, c, t));
  router = createRouter({ store, delivery, memory, sessions, providers, clock, toolsFor: (ctx) => tools(ctx), audit, onError: () => {} });
  closeAll = () => { for (const h of [memory, sessions, delivery, audit]) h.close(); store.close(); };
});
afterEach(() => { closeAll(); rmSync(dir, { recursive: true, force: true }); });

function world() {
  const mk = (name: string) => store.createAgent({ name, providerId: "scripted", model: "m" });
  const ada = mk("Ada"), bo = mk("Bo");
  const room = store.createRoom({ title: "Team", agentIds: [ada.id, bo.id] });
  if (room === "no-agent") throw new Error("room");
  return { ada, bo, room };
}
const owner = (cid: string, text: string) => {
  store.append({ conversationId: cid, senderId: "owner", senderName: "Owner", senderRole: "owner", text });
  router.onMessage(cid, { senderId: "owner", senderRole: "owner", text });
};
const agentSays = (cid: string, id: string, name: string, text: string) => {
  store.append({ conversationId: cid, senderId: id, senderName: name, senderRole: "agent", text });
  router.onMessage(cid, { senderId: id, senderRole: "agent", text });
};
const texts = (cid: string) => (store.messages(cid, {}) ?? []).map((m) => `${m.senderName}: ${m.text}`);

/** The four #407 reasons, by the sentence each wake text starts its reason with. */
const REASONS = {
  task: "You were given work in",
  question: "You were asked a question in",
  result: "You are shown a result you asked for in",
  fyi: "nobody asked you directly",
} as const;
const reasonsIn = (prompt: string) => (Object.keys(REASONS) as Array<keyof typeof REASONS>).filter((k) => prompt.includes(REASONS[k]));
const SENSE = "were between agents, and no person has spoken";
/** An agent that follows its wake text: NO_REPLY when nobody asked it, otherwise it pings the other agent by name only. */
const polite = (other: (id: string) => string): Reply => ({ agentId, prompt }) => (prompt.includes(REASONS.fyi) ? "NO_REPLY" : `@${other(agentId)}`);

describe("#407 acceptance audit", () => {
  it("criterion 1: each wake carries exactly one reason: task, question, result, or fyi (NO_REPLY)", async () => {
    const { ada, bo, room } = world();
    reply = ({ agentId, last }) => {
      if (agentId === ada.id && last.includes("find the date")) return "@Bo what is the release date?";
      if (agentId === bo.id && last.includes("release date")) return "Friday";
      return "NO_REPLY";
    };
    owner(room.id, "Ada, find the date"); await router.idle();
    owner(room.id, "Ada, status?"); await router.idle();
    for (let i = 0; i < AGENT_RUN_SENSE; i++) agentSays(room.id, ada.id, "Ada", `note ${i}`);
    agentSays(room.id, ada.id, "Ada", "@Bo"); await router.idle();
    expect(calls.length).toBeGreaterThanOrEqual(5);
    for (const c of calls) expect(reasonsIn(c.prompt), c.prompt).toHaveLength(1);
    const why = calls.map((c) => `${c.agentId === ada.id ? "Ada" : "Bo"}:${reasonsIn(c.prompt)[0]}`);
    expect(why).toEqual(["Ada:task", "Bo:question", "Ada:result", "Ada:question", "Bo:fyi"]);
  });

  it("criterion 2: after agent-only messages the wake says so with the time a person last spoke; a name-only reply then wakes unasked", async () => {
    const { ada, bo, room } = world();
    owner(room.id, "hi all"); await router.idle();
    const spoke = store.messages(room.id, {})!.at(-1)!.createdAt.slice(0, 16).replace("T", " ");
    // Below the threshold "@Bo" still asks Bo (a task), with no sense line.
    calls.length = 0;
    agentSays(room.id, ada.id, "Ada", "@Bo"); await router.idle();
    expect(calls.map((c) => [c.agentId, reasonsIn(c.prompt)])).toEqual([[bo.id, ["task"]]]);
    expect(calls[0]!.prompt).not.toContain(SENSE);
    for (let i = 2; i < AGENT_RUN_SENSE; i++) agentSays(room.id, ada.id, "Ada", `note ${i}`);
    calls.length = 0;
    agentSays(room.id, ada.id, "Ada", "@Bo"); await router.idle();
    const b = calls.find((c) => c.agentId === bo.id)!;
    expect(b.prompt).toContain(`The last ${AGENT_RUN_SENSE} messages were between agents, and no person has spoken since ${spoke} UTC; post only if you have a new result or a blocking question.`);
    expect(reasonsIn(b.prompt)).toEqual(["fyi"]);
    // A message that carries a question is not name-only: it still asks, with the sense line.
    calls.length = 0;
    agentSays(room.id, ada.id, "Ada", "@Bo can you check the build?"); await router.idle();
    const q = calls.find((c) => c.agentId === bo.id)!;
    expect(reasonsIn(q.prompt)).toEqual(["question"]);
    expect(q.prompt).toContain(SENSE);
  });

  // Was a gap (Q88): agentRun() read back only AGENT_RUN_SENSE + 1 messages, so from the 5th agent-only message on the note said "no
  // person has spoken here" and lost the time. It now reads back page by page; 60 messages crosses its first 50-message page.
  it("criterion 2: past the threshold, and past a page of agent-only messages, the note still gives the time a person last spoke", async () => {
    const { ada, bo, room } = world();
    owner(room.id, "hi all"); await router.idle();
    const spoke = store.messages(room.id, {})!.at(-1)!.createdAt.slice(0, 16).replace("T", " ");
    for (const run of [AGENT_RUN_SENSE, 60]) {
      while (texts(room.id).length - 1 < run) agentSays(room.id, ada.id, "Ada", `note ${texts(room.id).length}`);
      await router.idle(); calls.length = 0;
      agentSays(room.id, ada.id, "Ada", "@Bo"); await router.idle();
      expect(calls.find((c) => c.agentId === bo.id)!.prompt).toContain(`The last ${run + 1} messages were between agents, and no person has spoken since ${spoke} UTC`);
    }
  });

  it("criterion 3 (as amended by owner #468, D146): a long agent-only run is never paused, no notice is posted, and a person is never limited", async () => {
    const { ada, room } = world();
    let k = 0;
    reply = ({ agentId }) => (++k > 40 ? "NO_REPLY" : agentId === ada.id ? "@Bo" : "@Ada"); // ignores the fyi note on purpose
    owner(room.id, "Ada, start"); await router.idle();
    const all = store.messages(room.id, {})!;
    expect(all.filter((m) => m.senderRole === "agent")).toHaveLength(40);
    expect(all.filter((m) => m.senderRole === "system")).toEqual([]);
    expect(texts(room.id).some((t) => /Paused agent-to-agent chat/.test(t))).toBe(false);
    reply = ({ agentId }) => (agentId === ada.id ? "here" : "NO_REPLY");
    calls.length = 0;
    owner(room.id, "Ada, still there?"); await router.idle();
    expect(texts(room.id).at(-1)).toBe("Ada: here");
    expect(calls.find((c) => c.agentId === ada.id)!.prompt).not.toContain(SENSE); // the person's post ended the run
  });

  it("criterion 4: per agent, turns, NO_REPLY turns and agent-only runs are counted (the numbers GET /api/agents/activity serves)", async () => {
    const { ada, bo, room } = world();
    reply = polite((id) => (id === ada.id ? "Bo" : "Ada"));
    owner(room.id, "Ada, start"); await router.idle();
    const st = router.replyStats("2000-01-01");
    const a = st.get(ada.id)!, b = st.get(bo.id)!;
    const turns = (id: string) => calls.filter((c) => c.agentId === id).length;
    const silent = (id: string) => calls.filter((c) => c.agentId === id && c.prompt.includes(REASONS.fyi)).length;
    expect([a.turns, b.turns]).toEqual([turns(ada.id), turns(bo.id)]);
    expect([a.noReply, b.noReply]).toEqual([silent(ada.id), silent(bo.id)]);
    expect(a.noReply + b.noReply).toBe(1);
    expect([a.runs, b.runs]).toEqual([1, 1]); // one run reached the threshold; both members took part
    expect(router.replyStats("2999-01-01").size).toBe(0);
  });

  it("done when 1: two agents that follow their wake text stop by themselves, and acknowledgements past the threshold wake unasked", async () => {
    const { ada, bo, room } = world();
    reply = polite((id) => (id === ada.id ? "Bo" : "Ada"));
    owner(room.id, "Ada, start"); await router.idle();
    const agentPosts = store.messages(room.id, {})!.filter((m) => m.senderRole === "agent");
    expect(agentPosts).toHaveLength(AGENT_RUN_SENSE); // the name-only ping after the threshold is answered with NO_REPLY
    expect(reasonsIn(calls.at(-1)!.prompt)).toEqual(["fyi"]);
    calls.length = 0;
    agentSays(room.id, ada.id, "Ada", "Thanks @Bo!"); await router.idle();
    expect(calls.map((c) => [c.agentId, reasonsIn(c.prompt)])).toEqual([[bo.id, ["fyi"]]]);
  });

  it("done when 2 and 3: after a long agent-only run, a person's question gets an answer and an assigned task gets a result post", async () => {
    const { ada, room } = world();
    let k = 0;
    reply = ({ agentId }) => (++k > 30 ? "NO_REPLY" : agentId === ada.id ? "@Bo" : "@Ada");
    owner(room.id, "Ada, start"); await router.idle();
    calls.length = 0;
    reply = ({ agentId }) => (agentId === ada.id ? "teal" : "NO_REPLY");
    owner(room.id, "Ada, what colour?"); await router.idle();
    expect(reasonsIn(calls.find((c) => c.agentId === ada.id)!.prompt)).toEqual(["question"]);
    expect(texts(room.id).at(-1)).toBe("Ada: teal");
    calls.length = 0;
    reply = ({ agentId }) => (agentId === ada.id ? "done: PR #9" : "NO_REPLY");
    owner(room.id, "Ada, fix the build"); await router.idle();
    expect(reasonsIn(calls.find((c) => c.agentId === ada.id)!.prompt)).toEqual(["task"]);
    expect(texts(room.id).at(-1)).toBe("Ada: done: PR #9");
  });

  it("done when 4: the wake texts are pinned for every reason, with and without the agent-run line", () => {
    const base = { agentName: "Ada", conversationTitle: "Team", kind: "room" as const };
    const run = { count: 5, since: "2026-12-20 10:00 UTC" };
    const out = Object.fromEntries((["task", "question", "result", "fyi"] as const).flatMap((reason) => [
      [reason, wakeNote({ ...base, asked: reason !== "fyi", reason })],
      [`${reason}+run`, wakeNote({ ...base, asked: reason !== "fyi", reason, agentRun: run })],
    ]));
    expect(out).toMatchInlineSnapshot(`
      {
        "fyi": "[platform note for Ada] New messages arrived in the room "Team"; nobody asked you directly. Thanks, acknowledgements and updates need no reply: reply with exactly NO_REPLY, and never acknowledge an acknowledgement. Post only a new result or a blocking question. Your reply is posted there.",
        "fyi+run": "[platform note for Ada] New messages arrived in the room "Team"; nobody asked you directly. Thanks, acknowledgements and updates need no reply: reply with exactly NO_REPLY, and never acknowledge an acknowledgement. Post only a new result or a blocking question. Your reply is posted there. The last 5 messages were between agents, and no person has spoken since 2026-12-20 10:00 UTC; post only if you have a new result or a blocking question.",
        "question": "[platform note for Ada] You were asked a question in the room "Team". Answer it in one or two lines first. Your reply is posted there.",
        "question+run": "[platform note for Ada] You were asked a question in the room "Team". Answer it in one or two lines first. Your reply is posted there. The last 5 messages were between agents, and no person has spoken since 2026-12-20 10:00 UTC; post only if you have a new result or a blocking question.",
        "result": "[platform note for Ada] You are shown a result you asked for in the room "Team". Continue your work; don't comment on the result. Your reply is posted there. If there is nothing more to do, reply with exactly NO_REPLY.",
        "result+run": "[platform note for Ada] You are shown a result you asked for in the room "Team". Continue your work; don't comment on the result. Your reply is posted there. If there is nothing more to do, reply with exactly NO_REPLY. The last 5 messages were between agents, and no person has spoken since 2026-12-20 10:00 UTC; post only if you have a new result or a blocking question.",
        "task": "[platform note for Ada] You were given work in the room "Team". Do it and post only the result (a link, a number, what changed), not a plan or an acknowledgement. Your reply is posted there.",
        "task+run": "[platform note for Ada] You were given work in the room "Team". Do it and post only the result (a link, a number, what changed), not a plan or an acknowledgement. Your reply is posted there. The last 5 messages were between agents, and no person has spoken since 2026-12-20 10:00 UTC; post only if you have a new result or a blocking question.",
      }
    `);
  });
});
