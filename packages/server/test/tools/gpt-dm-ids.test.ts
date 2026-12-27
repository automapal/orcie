// [automapal-orcie-lead] #gpt-issues: a GPT agent guessed its DM ids three times because list_rooms showed rooms only. list_rooms now
// lists the agent's own DMs (owner and agent pairs) with their ids, and read_room takes { to: "owner" | agent name }.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openSqliteStore } from "../../src/adapters/sqlite-store.js";
import { openSqliteMemory } from "../../src/adapters/sqlite-memory.js";
import { createToolHandlers } from "../../src/domain/agent-tools.js";

let dir = ""; const closers: Array<() => void> = [];
afterEach(() => { for (const c of closers.splice(0)) c(); if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
const clock = { now: () => new Date("2026-12-18T09:00:00Z") };

function world() {
  dir = mkdtempSync(join(tmpdir(), "orcie-dmids-"));
  const store = openSqliteStore(dir, clock, "w"); const mem = openSqliteMemory(dir, "w");
  closers.push(() => mem.close(), () => store.close());
  const ada = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
  const bo = store.createAgent({ name: "Bo", providerId: "fake", model: "m" });
  const cy = store.createAgent({ name: "Cy", providerId: "fake", model: "m" });
  const pair = (a: string, b: string) => { const c = store.ensurePair(a, b); if (typeof c === "string") throw new Error(c); return c; };
  const adaBo = pair(ada.id, bo.id); const boCy = pair(bo.id, cy.id);
  const tools = createToolHandlers(mem, clock, () => true);
  return { store, mem, ada, bo, cy, adaBo, boCy, asAda: (tainted = false) => tools({ agentId: ada.id, conversationId: ada.dmId, tainted }) };
}

describe("DM ids for agents (#gpt-issues)", () => {
  it("list_rooms shows the owner DM and the agent's own chats with their ids, never another pair's chat", async () => {
    const { ada, adaBo, boCy, mem, asAda } = world();
    const out = await asAda()("list_rooms", {});
    expect(out).toContain("Your direct messages");
    expect(out).toContain(`- owner (id ${ada.dmId})`);
    expect(out).toContain(`- Bo (id ${adaBo.id})`);
    expect(out).not.toContain(boCy.id);
    expect(mem.chats(ada.id)).toEqual([{ id: adaBo.id, with: "Bo" }]);
    expect(mem.chats("nobody")).toEqual([]);
  });

  it("read_room to owner / an agent's name reads that DM; an agent it has no chat with gets a clear error and no chat is made", async () => {
    const { store, mem, ada, adaBo, asAda } = world();
    store.append({ conversationId: ada.dmId, senderId: "owner", senderName: "Owner", senderRole: "owner", text: "owner says hi" });
    store.append({ conversationId: adaBo.id, senderId: "x", senderName: "Bo", senderRole: "agent", text: "bo says hi" });
    expect(await asAda()("read_room", { to: "owner" })).toContain("owner says hi");
    expect(await asAda()("read_room", { to: "@bo" })).toContain("bo says hi");
    await expect(asAda()("read_room", { to: "Cy" })).rejects.toThrow(/no direct message with an agent named "cy"; list_rooms shows yours/);
    await expect(asAda()("read_room", { to: "nobody" })).rejects.toThrow(/no direct message/);
    expect(mem.chats(ada.id)).toEqual([{ id: adaBo.id, with: "Bo" }]); // no chat with Cy was made
    await expect(asAda()("read_room", { to: "owner", room: "x" })).rejects.toThrow("exactly one of conversationId, room or to");
    await expect(asAda(true)("read_room", { to: "owner" })).rejects.toThrow("untrusted input");
  });

  it("a name given as conversationId (be-3 passed \"automapal-orcie-lead\") reads that DM or room; unknown and not-yours keep one answer", async () => {
    const { store, ada, adaBo, boCy, asAda } = world();
    const room = store.createRoom({ title: "Design", agentIds: [ada.id] }); if (room === "no-agent") throw new Error("room");
    store.append({ conversationId: ada.dmId, senderId: "owner", senderName: "Owner", senderRole: "owner", text: "owner says hi" });
    store.append({ conversationId: adaBo.id, senderId: "x", senderName: "Bo", senderRole: "agent", text: "bo says hi" });
    store.append({ conversationId: room.id, senderId: "owner", senderName: "Owner", senderRole: "owner", text: "design at noon" });
    expect(await asAda()("read_room", { conversationId: "owner" })).toContain("owner says hi");
    expect(await asAda()("read_room", { conversationId: "Bo" })).toContain("bo says hi");
    expect(await asAda()("read_room", { conversationId: "#design" })).toContain("design at noon");
    expect(await asAda()("read_room", { conversationId: adaBo.id })).toContain("bo says hi");
    for (const id of ["Cy", "nobody", boCy.id, ""]) await expect(asAda()("read_room", { conversationId: id })).rejects.toThrow("not a conversation you are part of");
  });
});
