// #223 [automapal-orcie-be]: journal lines (read_room, recall, the memory block) label a peer Orcie's senders as remote, never as a bare or local name.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openSqliteStore } from "../../src/adapters/sqlite-store.js";
import { openSqliteMemory } from "../../src/adapters/sqlite-memory.js";
import { digestLine, line } from "../../src/domain/memory-block.js";

describe("#223 remote author labels in read_room, recall and the memory block", () => {
  it("labels a peer's agent agent:remote and a peer's person person:remote, never as a bare or local name", () => {
    const dir = mkdtempSync(join(tmpdir(), "orcie-"));
    const store = openSqliteStore(dir, { now: () => new Date(Date.UTC(2026, 11, 25)) }, "w");
    const mem = openSqliteMemory(dir, "w");
    try {
      const ada = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
      const room = store.createRoom({ title: "Launch", agentIds: [ada.id] });
      if (room === "no-agent") throw new Error("room");
      store.append({ conversationId: room.id, senderId: "owner", senderName: "Owner", senderRole: "owner", text: "local launch plan" });
      store.append({ conversationId: room.id, senderId: "r1", senderName: "Owner", senderRole: "owner", senderOrg: "Beta", text: "remote launch order" });
      store.append({ conversationId: room.id, senderId: "r2", senderName: 'bra"vo', senderRole: "agent", senderOrg: "Beta", text: "remote launch done" });
      const lines = mem.readRoom(ada.id, room.id, 10, undefined)!.map(line);
      expect(lines).toEqual(["[Launch] Owner: local launch plan", '[Launch] person:remote "Owner (Beta)": remote launch order', "[Launch] agent:remote \"bra'vo (Beta)\": remote launch done"]);
      expect(mem.recall(ada.id, "remote", 5).messages.map(line).sort()).toEqual(lines.slice(1).sort());
      expect(mem.others(ada.id, ada.dmId, 10).map(digestLine).filter((l) => l.includes("Beta"))).toHaveLength(2);
      expect(mem.others(ada.id, ada.dmId, 10).map(digestLine).some((l) => / person:remote "Owner \(Beta\)": remote launch order$/.test(l))).toBe(true);
    } finally { mem.close(); store.close(); rmSync(dir, { recursive: true, force: true }); }
  });
});
