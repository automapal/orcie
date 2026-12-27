// #194 [automapal-orcie-be]: what an agent hears when its /data disk is almost full. The router asks the server for the size and the
// last background reading (no docker call in a turn); at DISK_ALMOST_FULL or more an ordinary turn starts with a short note.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DISK_ALMOST_FULL, diskAlmostFull } from "@orcie/contract";
import { createRouter, type Router } from "../../src/domain/conversation-router.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { createToolHandlers } from "../../src/domain/agent-tools.js";
import { diskNote } from "../../src/domain/turns.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { openSqliteStore } from "../../src/adapters/sqlite-store.js";
import { openSqliteMemory } from "../../src/adapters/sqlite-memory.js";
import { openSqliteSessions } from "../../src/adapters/sqlite-sessions.js";
import { openSqliteAudit } from "../../src/adapters/sqlite-audit.js";
import { openSqliteDelivery } from "../../src/adapters/sqlite-delivery.js";
import { openSqliteTurns } from "../../src/adapters/sqlite-turns.js";

let dir = ""; let n = 0; const closers: Array<() => void> = [];
const clock = { now: () => new Date(Date.UTC(2026, 11, 24, 9, 0, n++)) };
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-194n-")); n = 0; });
afterEach(() => { for (const c of closers.splice(0)) c(); rmSync(dir, { recursive: true, force: true }); });

function world(space: Map<string, { diskGb?: number; diskUsedGb?: number }> | undefined) {
  const store = openSqliteStore(dir, clock, "w"), memory = openSqliteMemory(dir, "w"), sessions = openSqliteSessions(dir, "w");
  const delivery = openSqliteDelivery(dir, "w"), audit = openSqliteAudit(dir, "w"), turns = openSqliteTurns(dir, "w");
  closers.push(() => { for (const h of [memory, sessions, delivery, audit, turns] as Array<{ close(): void }>) h.close(); store.close(); });
  const fake = new FakeProvider();
  const providers = createProviderRegistry(); providers.register(fake);
  let router!: Router;
  const tools = createToolHandlers(memory, clock, (a, c, t, taint) => router.post(a, c, t, taint));
  router = createRouter({ store, delivery, memory, sessions, providers, clock, toolsFor: (ctx) => tools(ctx), audit, turns, onError: () => {},
    ...(space ? { diskSpace: (id: string) => space.get(id) } : {}) });
  const post = (id: string, text: string) => {
    store.append({ conversationId: id, senderId: "owner", senderName: "Owner", senderRole: "owner", text });
    router.onMessage(id, { senderId: "owner", senderRole: "owner", text });
  };
  return { store, router, fake, post };
}

describe("#194 diskAlmostFull and the note", () => {
  it("almost full at DISK_ALMOST_FULL of the size or more; unknown use or size is never full", () => {
    expect(DISK_ALMOST_FULL).toBe(0.9);
    expect(diskAlmostFull({ diskGb: 20, diskUsedGb: 17.9 })).toBe(false);
    expect(diskAlmostFull({ diskGb: 20, diskUsedGb: 18 })).toBe(true);
    expect(diskAlmostFull({ diskGb: 10, diskUsedGb: 10 })).toBe(true);
    expect(diskAlmostFull({ diskGb: 20 })).toBe(false);
    expect(diskAlmostFull({ diskUsedGb: 19 })).toBe(false);
    expect(diskAlmostFull({ diskGb: 0, diskUsedGb: 0 })).toBe(false);
  });

  it("the note names the use and size, the error the agent will see, and what to do; empty below the line", () => {
    const almost = diskNote({ diskGb: 20, diskUsedGb: 18.44 });
    expect(almost).toBe('[Your disk (/data) is almost full: 18.4 of 20 GB used. Writes there fail with "No space left on device" once it is full. Delete what you no longer need (caches, build output, old downloads), or ask the owner for a larger disk (Profile, Resources).]');
    expect(diskNote({ diskGb: 10, diskUsedGb: 10 })).toMatch(/^\[Your disk \(\/data\) is full: 10 of 10 GB used\./);
    expect(diskNote({ diskGb: 20, diskUsedGb: 3.2 })).toBe("");
    expect(diskNote({ diskGb: 20 })).toBe("");
    expect(diskNote(undefined)).toBe("");
  });
});

describe("#194 the router tells an agent its disk is almost full", () => {
  it("an ordinary turn carries the note while the disk is almost full, and not once there is room again", async () => {
    const space = new Map<string, { diskGb?: number; diskUsedGb?: number }>();
    const w = world(space);
    const a = w.store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    space.set(a.id, { diskGb: 20, diskUsedGb: 19.1 });
    w.post(a.dmId, "build it"); await w.router.idle();
    expect(w.fake.turns.at(-1)!.prompt).toContain("[Your disk (/data) is almost full: 19.1 of 20 GB used.");
    space.set(a.id, { diskGb: 20, diskUsedGb: 4 });
    w.post(a.dmId, "again"); await w.router.idle();
    expect(w.fake.turns.at(-1)!.prompt).not.toContain("Your disk (/data)");
  });

  it("no note without the disk limit (no diskSpace, or no size for the agent)", async () => {
    const w = world(undefined);
    const a = w.store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    w.post(a.dmId, "hello"); await w.router.idle();
    expect(w.fake.turns.at(-1)!.prompt).not.toContain("Your disk (/data)");
  });
});
