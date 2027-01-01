// #224 acceptance audit [automapal-orcie-be] (lead queue Q71). Issue 224: GAPS scenario 13, with relaxed mode off every gated tool
// refuses a tainted turn and is audited (upload D63 included, browser help D45 open by design, D145 relaxed the one exception); done
// when there is one test per gated tool with relaxed off and the GAPS row is done. A plain `it` is a want main meets; `it.fails`
// marks a gap, with its reason in the title. The unit tests live in d224-gated-tools-tainted.test.ts (gate, handler, pinned list);
// this pins they are still there and checks each want end to end: the real router, the fake provider, real stores, and a turn
// tainted by a web call (B1) before the gated call.
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRouter, type Router } from "../../src/domain/conversation-router.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { createToolHandlers, GATED } from "../../src/domain/agent-tools.js";
import { APPROVAL_TAINTED } from "../../src/domain/tool-gate.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { openSqliteStore } from "../../src/adapters/sqlite-store.js";
import { openSqliteMemory } from "../../src/adapters/sqlite-memory.js";
import { openSqliteSessions } from "../../src/adapters/sqlite-sessions.js";
import { openSqliteAudit } from "../../src/adapters/sqlite-audit.js";
import { openSqliteDelivery } from "../../src/adapters/sqlite-delivery.js";
import type { AuditLog, MemoryStore, SessionStore, Store } from "../../src/ports.js";

const ROOT = new URL("../../", import.meta.url);
const src = (rel: string) => readFileSync(new URL(rel, ROOT), "utf8");
const UNIT = "test/security/d224-gated-tools-tainted.test.ts";

let dir: string; let store: Store; let router: Router; let audit: AuditLog & { close(): void }; let fake: FakeProvider;
let memory: MemoryStore & { close(): void }; let sessions: SessionStore & { close(): void }; let handles: Array<{ close(): void }>;
let relaxed = false; let helped: string[] = []; let n = 0;
const clock = { now: () => new Date(Date.UTC(2026, 11, 20, 12, 0, n++)) };

function build() {
  store = openSqliteStore(dir, clock, "w");
  memory = openSqliteMemory(dir, "w"); sessions = openSqliteSessions(dir, "w");
  const delivery = openSqliteDelivery(dir, "w");
  audit = openSqliteAudit(dir, "w");
  handles = [memory, sessions, delivery, audit];
  fake = new FakeProvider();
  const providers = createProviderRegistry(); providers.register(fake);
  const browserHelp = (_ctx: unknown, reason: string) => { helped.push(reason); return Promise.resolve("the owner has your browser"); };
  const tools = createToolHandlers(memory, clock, (a, c, t, taint) => router.post(a, c, t, taint), undefined, undefined, browserHelp);
  router = createRouter({ store, delivery, memory, sessions, providers, clock, toolsFor: (ctx) => tools(ctx), audit, onError: () => {}, browserAvailable: true, relaxed: () => relaxed });
}
beforeEach(() => { dir = realpathSync(mkdtempSync(join(tmpdir(), "orcie-d224a-"))); n = 0; relaxed = false; helped = []; build(); });
afterEach(() => { for (const h of handles) h.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });

/** One owner turn in the agent's DM: a web call (taints the rest of the turn, B1), then `tool`. */
async function taintedCall(tool: string, args: Record<string, unknown> = {}) {
  const a = store.createAgent({ name: "Ada", providerId: "fake", model: "m", web: true, browser: true });
  fake.script([{ text: "ok", tools: [{ name: "WebFetch", args: { url: "https://news.example/" } }, { name: tool, args }] }]);
  store.append({ conversationId: a.dmId, senderId: "owner", senderName: "Owner", senderRole: "owner", text: "go" });
  router.onMessage(a.dmId, { senderId: "owner", senderRole: "owner", text: "go" });
  await router.idle();
  const t = fake.turns.at(-1)!;
  return { a, t, res: t.toolResults.find((r) => r.name === tool)!, refused: audit.recent(200).filter((e) => e.kind === "tool.refused") };
}
const reason = (tool: string) => (tool === "use_approval" ? APPROVAL_TAINTED : "not available while handling untrusted input");
const ARGS: Record<string, Record<string, unknown>> = { remember: { text: "a planted note" }, recall: { query: "note" } };

describe("1. relaxed off: every gated tool is refused in a tainted turn and audited, end to end (one test per tool)", () => {
  it.each([...GATED].sort())("%s", async (tool) => {
    const { a, res, refused } = await taintedCall(tool, ARGS[tool] ?? {});
    expect(res, `${tool} was called`).toBeDefined();
    expect(res.ok).toBe(false);
    expect(res.out).toContain(reason(tool));
    expect(refused.map((e) => [e.agentId, e.conversationId, e.detail])).toEqual([[a.id, a.dmId, `${tool}: ${reason(tool)}`]]);
  });
  it("a refused remember stores nothing (the tool never ran)", async () => {
    const { a } = await taintedCall("remember", ARGS.remember);
    expect(JSON.stringify(memory.recall(a.id, "planted", 10))).not.toContain("planted");
  });
});

it("2. upload (D63): share_file is gated, and refused in a tainted turn", async () => {
  expect(GATED.has("share_file")).toBe(true);
  const { res } = await taintedCall("share_file", { path: "out.txt" });
  expect(res.ok).toBe(false);
});

it("3. D45: request_browser_help is not gated; in a tainted turn it reaches the owner and nothing is refused", async () => {
  expect(GATED.has("request_browser_help")).toBe(false);
  const { res, refused } = await taintedCall("request_browser_help", { reason: "a captcha" });
  expect(res.ok).toBe(true);
  expect(helped).toHaveLength(1);
  expect(refused).toHaveLength(0);
});

it("4. D145: relaxed mode is the one exception; the same tainted turn runs remember and nothing is refused", async () => {
  relaxed = true;
  const { a, res, refused } = await taintedCall("remember", ARGS.remember);
  expect(res.ok).toBe(true);
  expect(refused).toHaveLength(0);
  expect(JSON.stringify(memory.recall(a.id, "planted", 10))).toContain("planted");
});

it("5. one unit test per gated tool with relaxed off, pinned to GATED, is still in the suite", () => {
  const unit = src(UNIT);
  for (const title of ["the gated list is exactly scenario 13's tools", "is refused in a tainted turn, audited tool.refused", "agent-wide", "defence in depth", "D145: runs when relaxed mode is on", "D45: request_browser_help is not gated"]) expect(unit, title).toContain(title);
  expect(unit).toContain("describe.each(SCENARIO_13)");
});

it("6. the GAPS row for scenario 13 is done and names #224", () => {
  const row = src("../../docs/GAPS.md").split("\n").find((l) => l.startsWith("| 13 "));
  expect(row).toBeDefined();
  expect(row).toContain("done (#224)");
  expect(row).not.toMatch(/\bpartial\b/);
});
