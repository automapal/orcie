// #568: while an agent has browser downloads, the first tool that isn't a platform tool taints the turn, on any runtime. Author: automapal-orcie-be-4.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../src/domain/conversation-router.js";
import { createProviderRegistry } from "../src/domain/provider-registry.js";
import { createToolHandlers } from "../src/domain/agent-tools.js";
import { FakeProvider } from "../src/adapters/fake-provider.js";
import { openSqliteStore } from "../src/adapters/sqlite-store.js";
import { openSqliteMemory } from "../src/adapters/sqlite-memory.js";
import { openSqliteSessions } from "../src/adapters/sqlite-sessions.js";
import { openSqliteAudit } from "../src/adapters/sqlite-audit.js";
import { openSqliteDelivery } from "../src/adapters/sqlite-delivery.js";
import { openSqliteTurns } from "../src/adapters/sqlite-turns.js";
import { openSqliteReminders } from "../src/adapters/sqlite-reminders.js";
import { openSqliteDownloads, type DownloadStore } from "../src/adapters/sqlite-downloads.js";
import { openSqliteNotices } from "../src/adapters/sqlite-notices.js";
import type { Store } from "../src/ports.js";

let dir: string; let has = true; let real: DownloadStore | undefined;
const clock = { now: () => new Date(Date.UTC(2026, 11, 21, 9, 0, 0)) };
let store: Store; let router: Router; let fake: FakeProvider; let closers: Array<{ close(): void }>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "orcie-dltaint-")); has = true; real = undefined;
  store = openSqliteStore(dir, clock, "w");
  const memory = openSqliteMemory(dir, "w"), sessions = openSqliteSessions(dir, "w"), audit = openSqliteAudit(dir, "w"), turns = openSqliteTurns(dir, "w");
  const delivery = openSqliteDelivery(dir, "w"), reminders = openSqliteReminders(dir, "w");
  fake = new FakeProvider();
  const providers = createProviderRegistry(); providers.register(fake);
  const tools = createToolHandlers(memory, clock, (a, c, t, taint) => router.post(a, c, t, taint), undefined, reminders);
  router = createRouter({ store, delivery, memory, sessions, providers, clock, toolsFor: (ctx) => tools(ctx), audit, turns, reminders, onError: () => {},
    downloads: { has: (id) => (real ? real.has(id) : has) } });
  closers = [memory, sessions, audit, turns, delivery, reminders];
});
afterEach(() => { real?.close(); for (const h of closers) h.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });

async function turn(tool: string): Promise<boolean> {
  const a = store.agent("ada") ?? store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
  fake.script([{ text: "done", tools: [{ name: tool, args: {}, end: "ok" }] }]);
  store.append({ conversationId: a.dmId, senderId: "owner", senderName: "Owner", senderRole: "owner", text: "go" });
  router.onMessage(a.dmId, { senderId: "owner", senderRole: "owner", text: "go" });
  await router.idle();
  const reply = store.messages(a.dmId, {})!.filter((m) => m.senderId !== "owner").at(-1)!;
  return reply.tainted === true;
}

describe("downloads taint the turn", () => {
  it.each(["Bash", "Read", "local_shell", "run_command"])("a %s call, whatever the runtime, taints the turn while the agent has downloads", async (tool) => {
    expect(await turn(tool)).toBe(true);
  });
  it("nothing taints once the owner has cleared the downloads", async () => {
    has = false;
    expect(await turn("Bash")).toBe(false);
  });
  it("a turn that calls only platform tools is not tainted by the downloads", async () => {
    expect(await turn("mcp__orcie__remember")).toBe(false);
  });
  it("#636: a file the owner allowed (cleared by name) is read untainted on the next turn; another listed file still taints", async () => {
    real = openSqliteDownloads(dir);
    const a = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    real.add(a.id, { name: "a.pdf", size: 5, sha256: "x" }, clock.now());
    real.add(a.id, { name: "b.pdf", size: 5, sha256: "y" }, clock.now());
    expect(await turn("Read")).toBe(true);
    expect(real.clearOne(a.id, "a.pdf")).toBe(true);
    expect(await turn("Read")).toBe(true); // b.pdf is still waiting for the owner
    expect(real.clearOne(a.id, "b.pdf")).toBe(true);
    expect(real.clearOne(a.id, "b.pdf")).toBe(false);
    expect(await turn("Read")).toBe(false);
  });
});

describe("#636 download notices", () => {
  it("one per saved file, dismissed by file or for the whole agent, and other notices are kept", () => {
    const n = openSqliteNotices(dir, "w");
    n.add({ type: "access.unusual_device", action: "invite_created", device: "Firefox" } as never, clock.now());
    const d = n.add({ type: "browser.download", agentId: "ada", file: "a.pdf" }, clock.now());
    expect(d).toMatchObject({ type: "browser.download", agentId: "ada", file: "a.pdf" });
    n.add({ type: "browser.download", agentId: "ada", file: "b.pdf" }, clock.now());
    n.add({ type: "browser.download", agentId: "bo", file: "a.pdf" }, clock.now());
    expect(n.open()).toHaveLength(4);
    expect(n.dismissDownloads("ada", "a.pdf")).toBe(1);
    expect(n.open().filter((x) => x.type === "browser.download").map((x) => x.type === "browser.download" && `${x.agentId}/${x.file}`)).toEqual(["bo/a.pdf", "ada/b.pdf"]);
    expect(n.dismissDownloads("ada")).toBe(1);
    expect(n.open().map((x) => x.type)).toEqual(["browser.download", "access.unusual_device"]);
    n.close();
  });
});
