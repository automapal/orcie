// D115: two owners, each with their own direct message with an agent. The agent is a member of both, but a turn in one owner's DM
// must not reach the other's through recall, read_room, send_message or the memory block, and the stream filter hides each DM
// from the other owner. Author: automapal-backend-dev-2.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openSqliteStore } from "../../src/adapters/sqlite-store.js";
import { openSqlitePeople } from "../../src/adapters/sqlite-people.js";
import { openSqliteMemory } from "../../src/adapters/sqlite-memory.js";
import { createToolHandlers } from "../../src/domain/agent-tools.js";
import { buildMemoryBlock } from "../../src/domain/memory-block.js";
import { eventForViewer, type Viewer } from "../../src/domain/stream-filter.js";
import type { MemoryStore, Store } from "../../src/ports.js";

let dir: string; let store: Store; let mem: MemoryStore & { close(): void };
const clock = { now: () => new Date("2026-12-13T12:00:00Z") };
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-")); store = openSqliteStore(dir, clock, "w"); mem = openSqliteMemory(dir, "w"); });
afterEach(() => { mem.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });
const say = (conversationId: string, text: string) => store.append({ conversationId, senderId: "owner", senderName: "Owner", senderRole: "owner", text });

function setup() {
  const ada = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
  const room = store.createRoom({ title: "Team", agentIds: [ada.id] });
  if (room === "no-agent") throw new Error("room");
  const people = openSqlitePeople(dir, "w", clock.now());
  const co = people.create({ displayName: "Co", email: "co@example.com", googleSub: null }, clock.now());
  people.makeOwner(co.id);
  people.close();
  const coDm = store.ensureCoOwnerDm(ada.id, co.id)!;
  const sent: Array<{ to: string; text: string }> = [];
  const tools = createToolHandlers(mem, clock, (_a, to, text) => { sent.push({ to, text }); return true; });
  return { ada, room, coDm, sent, asFirst: tools({ agentId: ada.id, conversationId: ada.dmId, tainted: false }), asCo: tools({ agentId: ada.id, conversationId: coDm, tainted: false }) };
}

describe("D115 an agent in two owners' DMs", () => {
  it("recall and read_room in one owner's DM never reach the other owner's, and the rooms stay shared", async () => {
    const { ada, room, coDm, asFirst, asCo } = setup();
    say(ada.dmId, "first owner secret about the merger"); say(coDm, "co-owner secret about the layoffs"); say(room.id, "room note about the roadmap");
    expect(await asFirst("recall", { query: "secret merger layoffs" })).toContain("merger");
    expect(await asFirst("recall", { query: "secret merger layoffs" })).not.toContain("layoffs");
    expect(await asCo("recall", { query: "secret merger layoffs" })).toContain("layoffs");
    expect(await asCo("recall", { query: "secret merger layoffs" })).not.toContain("merger");
    expect(await asCo("recall", { query: "roadmap" })).toContain("roadmap");
    await expect(asCo("read_room", { conversationId: ada.dmId })).rejects.toThrow("not a conversation you are part of");
    await expect(asFirst("read_room", { conversationId: coDm })).rejects.toThrow("not a conversation you are part of");
    expect(await asCo("read_room", { conversationId: coDm })).toContain("layoffs");
    expect(await asCo("read_room", { conversationId: room.id })).toContain("roadmap");
  });

  it("a room or agent-pair turn reaches no owner's DM once a co-owner exists, and everything it does read is still shared rooms", async () => {
    const { ada, room, coDm } = setup();
    say(ada.dmId, "first owner private budget figure"); say(coDm, "co-owner private hiring plan"); say(room.id, "room note about the roadmap");
    const tools = createToolHandlers(mem, clock, () => true);
    const inRoom = tools({ agentId: ada.id, conversationId: room.id, tainted: false });
    await expect(inRoom("read_room", { conversationId: ada.dmId })).rejects.toThrow("not a conversation you are part of");
    await expect(inRoom("read_room", { conversationId: coDm })).rejects.toThrow("not a conversation you are part of");
    expect(await inRoom("recall", { query: "budget figure hiring plan" })).toBe("nothing found");
    expect(await inRoom("read_room", { conversationId: room.id })).toContain("roadmap");
    expect(await inRoom("send_message", { to: "owner", text: "heads up" })).toBe("sent"); // writing to the owner still works from a room turn
  });

  it("a co-owner who has never listed their conversations still closes the first owner's DM to a room turn (no DM row needed)", async () => {
    const people = openSqlitePeople(dir, "w", new Date("2026-12-13T12:00:00Z"));
    const ada = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    const room = store.createRoom({ title: "Team", agentIds: [ada.id] });
    if (room === "no-agent") throw new Error("room");
    say(ada.dmId, "first owner note about the budget");
    const inRoom = createToolHandlers(mem, clock)({ agentId: ada.id, conversationId: room.id, tainted: false });
    expect(await inRoom("read_room", { conversationId: ada.dmId })).toContain("budget"); // no co-owner yet: D93
    const co = people.create({ displayName: "Co", email: "co@example.com", googleSub: null }, new Date("2026-12-13T12:00:00Z"));
    people.makeOwner(co.id); // approved as an owner; no conversation row exists for them
    expect(store.ownerDmsOf(ada.id)).toHaveLength(1);
    await expect(inRoom("read_room", { conversationId: ada.dmId })).rejects.toThrow("not a conversation you are part of");
    // An agent hired after that is covered the same way.
    const bo = store.createAgent({ name: "Bo", providerId: "fake", model: "m" });
    const roomBo = store.createRoom({ title: "More", agentIds: [bo.id] });
    if (roomBo === "no-agent") throw new Error("room");
    say(bo.dmId, "bo private plan");
    await expect(createToolHandlers(mem, clock)({ agentId: bo.id, conversationId: roomBo.id, tainted: false })("read_room", { conversationId: bo.dmId })).rejects.toThrow("not a conversation you are part of");
    people.close();
  });

  it("with no co-owner, a room turn reads the owner's DM as D93 says", async () => {
    const ada = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    const room = store.createRoom({ title: "Team", agentIds: [ada.id] });
    if (room === "no-agent") throw new Error("room");
    say(ada.dmId, "owner note about the budget");
    const inRoom = createToolHandlers(mem, clock)({ agentId: ada.id, conversationId: room.id, tainted: false });
    expect(await inRoom("read_room", { conversationId: ada.dmId })).toContain("budget");
  });

  it("send_message to 'owner' stays in the DM of the turn; the other owner's DM cannot be named", async () => {
    const { ada, coDm, sent, asFirst, asCo } = setup();
    await asCo("send_message", { to: "owner", text: "for the co-owner" });
    await asFirst("send_message", { to: "owner", text: "for the first owner" });
    expect(sent).toEqual([{ to: coDm, text: "for the co-owner" }, { to: ada.dmId, text: "for the first owner" }]);
    await expect(asCo("send_message", { conversationId: ada.dmId, text: "x" })).rejects.toThrow("not a conversation you are part of");
    await expect(asFirst("send_message", { conversationId: coDm, text: "x" })).rejects.toThrow("not a conversation you are part of");
  });

  it("the memory block of a turn in one DM carries nothing from the other", () => {
    const { ada, coDm, room } = setup();
    say(ada.dmId, "first owner private budget figure"); say(coDm, "co-owner private hiring plan"); say(room.id, "room private roadmap note");
    const block = (cid: string) => buildMemoryBlock(mem, { agentId: ada.id, conversationId: cid, prompt: "budget figure hiring plan private", sessionIsNew: true });
    expect(block(coDm)).not.toContain("budget figure");
    expect(block(ada.dmId)).not.toContain("hiring plan");
    expect(block(coDm)).toContain("roadmap"); // the block does draw on the agent's other conversations, so the two checks above mean something
    expect(block(ada.dmId)).toContain("roadmap");
  });

  it("the stream never carries one owner's DM to the other owner", () => {
    const { ada, coDm } = setup();
    const coId = coDm.slice(`dm-${ada.id}-`.length);
    const hides = (owner: string) => (cid: string) => { const o = store.dmOwnerOf(cid); return o !== undefined && o !== owner; };
    const first: Viewer = { role: "owner", hides: hides("owner") }, co: Viewer = { role: "owner", hides: hides(coId) };
    const ev = (cid: string) => ({ type: "message", message: { conversationId: cid, text: "x" } });
    expect(eventForViewer(co, ev(ada.dmId))).toBeUndefined();
    expect(eventForViewer(first, ev(coDm))).toBeUndefined();
    expect(eventForViewer(first, ev(ada.dmId))).toBeDefined();
    expect(eventForViewer(co, ev(coDm))).toBeDefined();
    expect(eventForViewer(co, { type: "conversation", conversationId: ada.dmId, unread: 1 })).toBeUndefined();
    expect(eventForViewer(co, { type: "typing", conversationId: ada.dmId, agentId: ada.id })).toBeUndefined();
    expect(eventForViewer(co, { type: "agent", agentId: ada.id, status: "working", workingIn: [ada.dmId] })).toBeUndefined();
  });

  // Q202 [automapal-orcie-fe-2] (lead nit #9572): a co-owner's DM closed on removal or demotion (closePersonDms) is no
  // longer one of the agent's owner DMs, so notices stop going to it; the first owner's DM stays.
  it("ownerDmsOf skips a co-owner DM once it is closed", () => {
    const { ada, coDm } = setup();
    expect(store.ownerDmsOf(ada.id).map((d) => d.conversationId)).toEqual([ada.dmId, coDm]);
    const co = store.ownerDmsOf(ada.id)[1]!.personId;
    expect(store.closePersonDms!(co)).toEqual([coDm]);
    expect(store.ownerDmsOf(ada.id)).toEqual([{ conversationId: ada.dmId, personId: "owner" }]);
  });
});
