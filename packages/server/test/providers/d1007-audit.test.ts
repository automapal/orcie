// #1007 audit [automapal-orcie-be]: one test per criterion of the issue, against main. A criterion that holds is a plain `it`;
// a gap is an `it.fails` whose title says what is missing.
//  1a the cooldown honours retry-after and the reset headers         1b one cooldown for the whole account (every agent)
//  1c one notice per room: "<provider> usage limit reached, resumes at HH:MM"
//  1d queued turns wake at the reset, once                              1e agent-to-agent and scheduled turns make no call meanwhile
//  2a repeated 429 rows of one agent collapse into one row with a count, per agent (Q111)
//  2b model calls are not listed under Changes                          2c they are listed under Tool calls
//  3  tests exist with the fake provider_limit and a stubbed 429 with retry-after
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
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
import { openSqliteReminders } from "../../src/adapters/sqlite-reminders.js";
import { collapsingAudit } from "../../src/adapters/audit-repeat.js";
import { createModelLimiter, createProviderCooldown, deepseekRules, proxyModelCall, resetAt, type ModelProxyDeps } from "../../src/adapters/model-proxy.js";
import type { Store } from "../../src/ports.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = join(HERE, "../../../../apps/web/src");
const T0 = Date.UTC(2026, 11, 18, 9, 0, 0);
const RESET = T0 + 65 * 60_000; // 10:05 UTC
const KEY = "sk-" + "a".repeat(32);
let nowMs = T0;
const clock = { now: () => new Date(nowMs) };
let dir: string; let store: Store; let router: Router; let fake: FakeProvider; let claude: FakeProvider; let reminders: ReturnType<typeof openSqliteReminders>;
let closers: Array<{ close(): void }>;

beforeEach(() => {
  nowMs = T0;
  dir = mkdtempSync(join(tmpdir(), "orcie-d1007-"));
  store = openSqliteStore(dir, clock, "w");
  const memory = openSqliteMemory(dir, "w"), sessions = openSqliteSessions(dir, "w"), audit = openSqliteAudit(dir, "w"), turns = openSqliteTurns(dir, "w"), delivery = openSqliteDelivery(dir, "w");
  reminders = openSqliteReminders(dir, "w");
  fake = new FakeProvider();
  claude = new FakeProvider("claude");
  const providers = createProviderRegistry(); providers.register(fake); providers.register(claude);
  const tools = createToolHandlers(memory, clock, (a, c, t, taint) => router.post(a, c, t, taint));
  router = createRouter({ store, delivery, memory, sessions, providers, clock, toolsFor: (ctx) => tools(ctx), audit, turns, reminders, onError: () => {} });
  closers = [memory, sessions, audit, turns, delivery, reminders];
});
afterEach(() => { for (const h of closers) h.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });

const texts = (cid: string) => store.messages(cid, {})!.map((m) => m.text);
const limitNotices = (cid: string) => texts(cid).filter((t) => t.includes("usage limit"));
const ownerSays = async (cid: string, text: string) => {
  store.append({ conversationId: cid, senderId: "owner", senderName: "Owner", senderRole: "owner", text });
  router.onMessage(cid, { senderId: "owner", senderRole: "owner", text });
  await router.idle();
};
/** Ada's provider answers 429 with a reset at 10:05; returns Ada once the cooldown is in force. */
const cooledAda = async () => {
  const a = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
  fake.script([{ fail: "provider_limit", resumeAt: RESET }, "ada answers"], a.id);
  await ownerSays(a.dmId, "first");
  expect(fake.turns).toHaveLength(1);
  return a;
};

/** A fake agent service and provider answering `status` with `headers`: what reached the provider, and the audit sink's calls. */
function proxy(status: number, headers: Record<string, string>) {
  const upstream: string[] = [];
  const doFetch = (async (u: string | URL | Request) => {
    const url = String(u);
    if (url.startsWith("http://agent/modelbody/")) return new Response(JSON.stringify({ model: "deepseek-flash", max_tokens: 100, messages: [] }), { status: 200 });
    if (url.startsWith("http://agent/modelresponse/")) return new Response(null, { status: 204 });
    upstream.push(url);
    return new Response('{"type":"error","error":{"type":"rate_limit_error"}}', { status, headers: { "content-type": "application/json", ...headers } });
  }) as typeof fetch;
  let ids = 0;
  const line = () => ({ id: (++ids).toString(16).padStart(24, "0"), provider: "anthropic", method: "POST", path: "/v1/messages", headers: {}, length: 10 });
  return { upstream, doFetch, line };
}

describe("#1007 audit: 1 provider-wide cooldown", () => {
  it("1a the reset comes from retry-after, else the provider's reset headers", () => {
    expect(resetAt(new Headers({ "retry-after": "120" }), T0)).toBe(T0 + 120_000);
    expect(resetAt(new Headers({ "anthropic-ratelimit-unified-status": "rejected", "anthropic-ratelimit-unified-reset": String(RESET / 1000) }), T0)).toBe(RESET);
    expect(resetAt(new Headers({ "anthropic-ratelimit-tokens-reset": new Date(RESET).toISOString() }), T0)).toBe(RESET);
  });

  it("1b one upstream 429 cools the whole account down: other agents' calls are refused without reaching the provider", async () => {
    const { upstream, doFetch, line } = proxy(429, { "retry-after": "3600" });
    const cooldown = createProviderCooldown();
    const deps = (agentId: string): ModelProxyDeps => ({ fetch: doFetch, base: "http://agent", agentToken: "t", agentId, hiredModel: "deepseek-flash", webAllowed: () => false,
      credential: () => KEY, rules: deepseekRules("https://ds.test/anthropic"), limiter: createModelLimiter(), cooldown, cooldownKey: "acct", audit: () => {} });
    await proxyModelCall(deps("a1"), line(), new AbortController().signal);
    for (const a of ["a1", "a2", "a3"]) await proxyModelCall(deps(a), line(), new AbortController().signal);
    expect(upstream).toHaveLength(1);
    expect(cooldown.until("acct")).toBeGreaterThan(Date.now() + 3_000_000);
  });

  it("1c one notice per room with the reset time, even when two agents hit the limit", async () => {
    const a = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
    const b = store.createAgent({ name: "Bo", providerId: "fake", model: "m" });
    const room = store.createRoom({ title: "Team", agentIds: [a.id, b.id] });
    if (room === "no-agent") throw new Error("room");
    fake.script([{ fail: "provider_limit", resumeAt: RESET }], a.id);
    fake.script([{ fail: "provider_limit", resumeAt: RESET }], b.id);
    await ownerSays(room.id, "@here status?");
    const notes = limitNotices(room.id);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("10:05 UTC");
  });

  // Was a gap; fixed by Q80 [automapal-orcie-be-3].
  it("1c the notice names the provider (\"Claude usage limit reached\"), not \"The AI provider's usage limit\"", async () => {
    // A Claude agent (a fake registered as "claude"); that one notice is posted at all is the plain 1c test above.
    const a = store.createAgent({ name: "Ada", providerId: "claude", model: "m" });
    claude.script([{ fail: "provider_limit", resumeAt: RESET }], a.id);
    await ownerSays(a.dmId, "hi");
    expect(claude.turns).toHaveLength(1);
    expect(limitNotices(a.dmId)).toHaveLength(1);
    expect(limitNotices(a.dmId)[0]).toMatch(/Claude usage limit/);
  });
  // Q80 [automapal-orcie-be-3]: the web's words get the provider id too; a limit without a reset time names the provider as well.
  it("1c the notice carries the provider id in noticeParams, with or without a reset time", async () => {
    const a = store.createAgent({ name: "Ada", providerId: "claude", model: "m" });
    claude.script([{ fail: "provider_limit", resumeAt: RESET }], a.id);
    await ownerSays(a.dmId, "hi");
    const b = store.createAgent({ name: "Bo", providerId: "claude", model: "m" });
    claude.script([{ fail: "provider_limit" }], b.id);
    await ownerSays(b.dmId, "hi");
    const limits = (cid: string) => store.messages(cid, {})!.filter((m) => m.noticeReason?.startsWith("turn.provider_limit")).map((m) => [m.noticeReason, m.noticeParams?.["provider"]]);
    expect(limits(a.dmId)).toEqual([["turn.provider_limit_until", "claude"]]);
    expect(limits(b.dmId)).toEqual([["turn.provider_limit", "claude"]]);
    expect(limitNotices(b.dmId)).toEqual(["Bo could not answer: its Claude usage limit was reached. Try again later."]);
  });

  it("1d the queued turn is woken at the reset, once, and answers what was sent", async () => {
    const a = await cooledAda();
    nowMs = RESET - 1000; router.tick(); await router.idle();
    expect(fake.turns).toHaveLength(1);
    nowMs = RESET + 1000; router.tick(); await router.idle();
    expect(fake.turns).toHaveLength(2);
    expect(fake.turns[1]!.prompt).toContain("first");
    expect(texts(a.dmId)).toContain("ada answers");
    router.tick(); await router.idle();
    expect(fake.turns).toHaveLength(2);
  });

  it("1e an agent-to-agent message during the cooldown makes no call; it is answered at the reset", async () => {
    const a = await cooledAda();
    const b = store.createAgent({ name: "Bo", providerId: "fake", model: "m" });
    const room = store.createRoom({ title: "Pair", agentIds: [a.id, b.id] });
    if (room === "no-agent") throw new Error("room");
    nowMs = T0 + 10 * 60_000;
    router.post(b.id, room.id, "@Ada please check the build"); await router.idle();
    expect(fake.turns.filter((t) => t.agentId === a.id)).toHaveLength(1);
    nowMs = RESET + 1000; router.tick(); await router.idle();
    expect(fake.turns.some((t) => t.agentId === a.id && t.prompt.includes("please check the build"))).toBe(true);
  });

  it("1e a reminder (scheduled turn) during the cooldown makes no call; it runs at the reset", async () => {
    const a = await cooledAda();
    nowMs = T0 + 20 * 60_000;
    const r = reminders.addReminder(a.id, "check the build", new Date(nowMs), clock.now(), a.dmId);
    if (r === "limit") throw new Error("limit");
    router.remind(r); await router.idle();
    expect(texts(a.dmId)).toContain("Reminder for Ada: check the build");
    expect(fake.turns).toHaveLength(1);
    nowMs = RESET + 1000; router.tick(); await router.idle();
    expect(fake.turns).toHaveLength(2);
    expect(fake.turns[1]!.prompt).toContain("check the build");
  });
});

describe("#1007 audit: 2 fewer audit rows", () => {
  let adir: string | undefined;
  afterEach(() => { if (adir) rmSync(adir, { recursive: true, force: true }); adir = undefined; });
  /** Three agents' 429s through the proxy during one cooldown, into the audit log the server uses. */
  const rowsAfter429s = async (agents: string[]) => {
    adir = mkdtempSync(join(tmpdir(), "orcie-d1007-audit-"));
    const log = openSqliteAudit(adir, "w");
    const sink = collapsingAudit(log);
    const { doFetch, line } = proxy(429, { "retry-after": "3600" });
    const cooldown = createProviderCooldown();
    for (const agentId of agents) {
      await proxyModelCall({ fetch: doFetch, base: "http://agent", agentToken: "t", agentId, hiredModel: "deepseek-flash", webAllowed: () => false, credential: () => KEY,
        rules: deepseekRules("https://ds.test/anthropic"), limiter: createModelLimiter(), cooldown, cooldownKey: "acct",
        audit: (a, detail, key) => sink({ kind: "model.call", agentId: a, detail }, key) }, line(), new AbortController().signal);
    }
    const rows = log.page({ limit: 50 }).map((r) => ({ agentId: r.agentId, detail: r.detail }));
    log.close();
    return rows;
  };

  it("2a one agent's repeated 429s are one row with a count", async () => {
    const rows = await rowsAfter429s(["a1", "a1", "a1", "a1"]);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.detail).toMatch(/\(\+3 more\)$/);
  });

  // Closed by Q111 [automapal-orcie-fe-3]
  it("2a another agent's 429s in the same cooldown get their own row with their own count", async () => {
    const rows = await rowsAfter429s(["a1", "a1", "a2", "a2"]);
    expect(rows.map((r) => r.agentId).sort()).toEqual(["a1", "a2"]);
    expect(rows.every((r) => /\(\+1 more\)$/.test(r.detail))).toBe(true);
  });

  it("2b Changes (\"Everything\") asks the server to leave model calls out, and the server does", () => {
    const page = readFileSync(join(WEB, "AuditPage.tsx"), "utf8");
    expect(page).toMatch(/AUDIT_ALL_EXCLUDES = "model\."/);
    expect(page).toMatch(/exclude: AUDIT_ALL_EXCLUDES/);
    adir = mkdtempSync(join(tmpdir(), "orcie-d1007-audit-"));
    const log = openSqliteAudit(adir, "w");
    try {
      log.record({ kind: "model.call", agentId: "a1", detail: "POST /v1/messages 429" }, new Date());
      log.record({ kind: "agent.hired", agentId: "a1", detail: "hired" }, new Date());
      expect(log.page({ limit: 10, exclude: "model." }).map((r) => r.kind)).toEqual(["agent.hired"]);
    } finally { log.close(); }
  });

  // Closed by Q110 [automapal-orcie-fe-3]: the Tool calls tab has Show → Model calls (model.* audit rows).
  it("2c model calls are listed under Tool calls (ActivityFeed's Model calls view)", () => {
    const feed = readFileSync(join(WEB, "ActivityFeed.tsx"), "utf8");
    expect(feed).toMatch(/model\.call|kind: "model\./);
  });
});

describe("#1007 audit: 3 tests", () => {
  it("3 router tests use the fake provider_limit, proxy tests a stubbed 429 with retry-after", () => {
    const router = join(HERE, "provider-limit-cooldown.test.ts"), prox = join(HERE, "provider-cooldown-proxy.test.ts");
    expect(existsSync(router) && existsSync(prox)).toBe(true);
    expect(readFileSync(router, "utf8")).toMatch(/fail: "provider_limit", resumeAt/);
    expect(readFileSync(prox, "utf8")).toMatch(/harness\(429, \{ "retry-after"/);
  });
});
