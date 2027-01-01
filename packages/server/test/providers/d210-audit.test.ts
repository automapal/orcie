// #210 audit (Q53, "turns queued during an image rebuild"): a message sent while `orcie up` rebuilds the agent images is kept and
// answered once the build is done, with nothing sent again; one notice per room; the same queue as a busy agent's.
// The feature's own tests are images-building-queue.test.ts; this file checks each criterion of the issue.
// Author: [automapal-orcie-be]
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../src/domain/conversation-router.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { createToolHandlers } from "../../src/domain/agent-tools.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { openSqliteStore } from "../../src/adapters/sqlite-store.js";
import { openSqliteMemory } from "../../src/adapters/sqlite-memory.js";
import { openSqliteSessions } from "../../src/adapters/sqlite-sessions.js";
import { openSqliteAudit } from "../../src/adapters/sqlite-audit.js";
import { openSqliteDelivery } from "../../src/adapters/sqlite-delivery.js";
import { openSqliteTurns } from "../../src/adapters/sqlite-turns.js";
import type { Store } from "../../src/ports.js";

let dir: string; let building: boolean;
const clock = { now: () => new Date(Date.UTC(2026, 11, 18, 9, 0, 0)) };
let store: Store; let delivery: ReturnType<typeof openSqliteDelivery>; let router: Router; let fake: FakeProvider; let closers: Array<{ close(): void }>;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "orcie-d210-"))); building = true;
  store = openSqliteStore(dir, clock, "w");
  const memory = openSqliteMemory(dir, "w"), sessions = openSqliteSessions(dir, "w"), audit = openSqliteAudit(dir, "w"), turns = openSqliteTurns(dir, "w");
  delivery = openSqliteDelivery(dir, "w");
  fake = new FakeProvider();
  const providers = createProviderRegistry(); providers.register(fake);
  const tools = createToolHandlers(memory, clock, (a, c, t, taint) => router.post(a, c, t, taint));
  router = createRouter({ store, delivery, memory, sessions, providers, clock, toolsFor: (ctx) => tools(ctx), audit, turns, onError: () => {}, imagesBuilding: () => building });
  closers = [memory, sessions, audit, turns, delivery];
});
afterEach(() => { for (const h of closers) h.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });

const texts = (cid: string) => store.messages(cid, {})!.map((m) => m.text);
const buildNotices = (cid: string) => texts(cid).filter((t) => /building its agent images|update finishes/.test(t));
const ownerSays = async (cid: string, text: string) => {
  store.append({ conversationId: cid, senderId: "owner", senderName: "Owner", senderRole: "owner", text });
  router.onMessage(cid, { senderId: "owner", senderRole: "owner", text });
  await router.idle();
};
const buildEnds = async () => { building = false; router.tick(); await router.idle(); };
const src = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

describe("#210 audit: turns during an image rebuild", () => {
  it("(1) a message whose turn fails during the build is kept: still unseen, and the notice says so (no \"send again\")", async () => {
    const a = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    fake.script([{ fail: "transient" }, "later"]);
    await ownerSays(a.dmId, "deploy status?");
    expect(delivery.unseen(a.id, a.dmId, 10).map((m) => m.text)).toContain("deploy status?");
    const n = buildNotices(a.dmId);
    expect(n).toHaveLength(1);
    expect(n[0]).toContain("Your message is kept");
    expect(n[0]).not.toMatch(/send the message again/i);
  });

  // Met (Q133) [automapal-orcie-be-4]: a container down during the build is queued like any failure then, and answers after it.
  it("(1) a container that is down during the build (the agent's container being replaced) is queued, not told to send again", async () => {
    const a = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    fake.script([{ fail: "container_down" }, "later"]);
    await ownerSays(a.dmId, "deploy status?");
    expect(texts(a.dmId).some((t) => /send the message again/i.test(t))).toBe(false);
    expect(buildNotices(a.dmId)).toEqual([expect.stringContaining("Your message is kept")]);
    await buildEnds();
    expect(fake.turns).toHaveLength(2);
    expect(fake.turns[1]!.prompt).toContain("deploy status?");
    expect(texts(a.dmId)).toContain("later");
  });

  it("(1) outside a build, a container that is down still gets the Restart notice", async () => {
    building = false;
    const a = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    fake.script([{ fail: "container_down" }]);
    await ownerSays(a.dmId, "deploy status?");
    const row = store.messages(a.dmId, {})!.find((m) => m.noticeReason === "turn.container_down");
    expect(row?.text).toMatch(/Restart it, then send the message again/);
    expect(buildNotices(a.dmId)).toHaveLength(0);
  });

  it("(2) it starts by itself once the build ends, once, with the original message; nothing runs while it builds", async () => {
    const a = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    fake.script([{ fail: "transient" }, "the answer"]);
    await ownerSays(a.dmId, "deploy status?");
    router.tick(); await router.idle(); router.tick(); await router.idle();
    expect(fake.turns).toHaveLength(1);
    await buildEnds();
    expect(fake.turns).toHaveLength(2);
    expect(fake.turns[1]!.prompt).toContain("deploy status?");
    expect(texts(a.dmId)).toContain("the answer");
    expect(delivery.unseen(a.id, a.dmId, 10)).toHaveLength(0);
    router.tick(); await router.idle();
    expect(fake.turns).toHaveLength(2);
  });

  it("(2) every agent of a room that failed during the build answers after it", async () => {
    const a = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    const b = store.createAgent({ name: "Bo", providerId: "fake", model: "m" });
    const room = store.createRoom({ title: "Team", agentIds: [a.id, b.id] });
    if (room === "no-agent") throw new Error("room");
    fake.script([{ fail: "transient" }, "ada here"], a.id);
    fake.script([{ fail: "transient" }, "bo here"], b.id);
    await ownerSays(room.id, "@here status?");
    expect(fake.turns).toHaveLength(2);
    await buildEnds();
    expect(fake.turns).toHaveLength(4);
    expect(texts(room.id)).toEqual(expect.arrayContaining(["ada here", "bo here"]));
  });

  // [automapal-orcie-be-3] #210 (3) fixed: in a room the notice names no agent, so the agents failing there share one.
  it("(3) one notice per room, not one per agent: two agents failing in one room during the build post one, naming neither", async () => {
    const a = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    const b = store.createAgent({ name: "Bo", providerId: "fake", model: "m" });
    const room = store.createRoom({ title: "Team", agentIds: [a.id, b.id] });
    if (room === "no-agent") throw new Error("room");
    fake.script([{ fail: "transient" }], a.id);
    fake.script([{ fail: "transient" }], b.id);
    await ownerSays(room.id, "@here status?");
    expect(fake.turns).toHaveLength(2);
    const n = buildNotices(room.id);
    expect(n).toHaveLength(1);
    expect(n[0]).toContain("Your message is kept");
    expect(n[0]).not.toMatch(/Ada|Bo\b|send the message again/i);
    const row = store.messages(room.id, {})!.find((m) => m.text === n[0]);
    expect(row?.noticeReason).toBe("turn.images_building");
    expect(row?.noticeParams ?? {}).toEqual({});
    expect(row?.noticeAgentId).toBeUndefined();
  });

  it("(3) each agent's own DM still gets the notice naming it", async () => {
    const a = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    const b = store.createAgent({ name: "Bo", providerId: "fake", model: "m" });
    fake.script([{ fail: "transient" }], a.id);
    fake.script([{ fail: "transient" }], b.id);
    await ownerSays(a.dmId, "status?");
    await ownerSays(b.dmId, "status?");
    expect(buildNotices(a.dmId)).toEqual([expect.stringMatching(/^Ada will answer/)]);
    expect(buildNotices(b.dmId)).toEqual([expect.stringMatching(/^Bo will answer/)]);
  });

  it("(4) the same queue as a busy agent's: messages sent during the build are answered in that one turn, not one turn each", async () => {
    const a = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    fake.script([{ fail: "transient" }, { fail: "transient" }, "both answered"]);
    await ownerSays(a.dmId, "first");
    await ownerSays(a.dmId, "second");
    expect(fake.turns).toHaveLength(2);
    await buildEnds();
    expect(fake.turns).toHaveLength(3);
    expect(fake.turns[2]!.prompt).toContain("first");
    expect(fake.turns[2]!.prompt).toContain("second");
  });

  it("(4) the server wires it: the build marker `orcie up` writes and removes, and the router's tick on a 5 s timer", () => {
    const server = src("../../src/adapters/http/server.ts"), ops = src("../../src/cli/ops.ts");
    expect(ops).toMatch(/export const buildingMark = \(d: Deps\) => join\(d\.dataDir, "images-building"\);/);
    expect(ops).toMatch(/\} finally \{ rmSync\(buildingMark\(d\), \{ force: true \}\); \}/);
    expect(server).toMatch(/imagesBuilding: \(\) => \{ try \{ return Date\.now\(\) - Date\.parse\(readFileSync\(join\(opts\.dataDir, "images-building"\), "utf8"\)\.trim\(\)\) < 30 \* 60_000; \}/);
    expect(server).toMatch(/const reminderTimer = setInterval\(\(\) => \{[^\n]*router\.tick\(\);[^\n]*\}, 5000\);/);
  });

  it("(5) a test exists where a message during the build is answered after it with no resend", () => {
    const f = new URL("./images-building-queue.test.ts", import.meta.url);
    expect(existsSync(f)).toBe(true);
    const t = readFileSync(f, "utf8");
    expect(t).toMatch(/a turn that fails during the build is answered by itself once the build ends, once/);
    expect(t).toMatch(/building = false;\s*router\.tick\(\); await router\.idle\(\);\s*expect\(fake\.turns\)\.toHaveLength\(2\);/);
  });
});
