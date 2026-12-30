// D120: who used which agent. Who a turn counts to, the counter (one row per day, person and agent; pruned past 31 days), the view's
// sums and costs, and that the table holds no text and no conversation id.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { openSqliteUsage } from "../../src/adapters/sqlite-usage.js";
import { createUsageCounter, fitUsageBuckets, usageFromDay, usagePersonName, usageView, type UsageRow } from "../../src/domain/usage.js";

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "orcie-d120-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
let now = new Date("2026-12-14T10:00:00Z");
const setup = () => {
  const dir = tmp();
  const store = openSqliteUsage(dir, "default");
  const u = createUsageCounter({ store, now: () => now, personKey: (s) => (s === "owner" ? "p_owner" : s), personName: (k) => ({ p_owner: "Owner", p_mia: "Mia (member)" } as Record<string, string>)[k] });
  return { dir, store, u };
};
const line = (senderId: string, senderRole: "owner" | "member" | "agent" | "system" | "guest", senderOrg?: string) => ({ senderId, senderRole, ...(senderOrg ? { senderOrg } : {}) });

describe("D120: who a turn counts to", () => {
  it("a member's DM counts to the member; the owner's line to the owner; a room turn to whoever posted the newest line", () => {
    const { u } = setup();
    expect(u.payer("a", [line("p_mia", "member")])).toBe("p_mia");
    expect(u.payer("a", [line("owner", "owner")])).toBe("p_owner");
    expect(u.payer("a", [line("owner", "owner"), line("p_mia", "member"), line("system", "system")])).toBe("p_mia");
  });
  it("an agent-to-agent chain counts to the person who started it", () => {
    const { u } = setup();
    u.started("ada", "r1", u.payer("r1", [line("p_mia", "member")]));
    expect(u.payer("r1", [line("ada", "agent")])).toBe("p_mia");
    u.started("bea", "r1", "p_mia");
    expect(u.payer("r1", [line("bea", "agent")])).toBe("p_mia");
    // An agent whose turns nobody started counts to Agents and reminders.
    expect(u.payer("r1", [line("dan", "agent")])).toBe("system");
  });
  it("one agent's turns in two conversations at once keep their own payers (backend on d43bb5eb)", () => {
    const { u } = setup();
    u.started("ada", "dm_mia", "p_mia");
    u.started("ada", "dm_owner", "p_owner");
    expect(u.payer("dm_mia", [line("ada", "agent")])).toBe("p_mia");
    expect(u.payer("dm_owner", [line("ada", "agent")])).toBe("p_owner");
    // A line ada never posted in a conversation does not borrow another conversation's payer.
    expect(u.payer("r9", [line("ada", "agent")])).toBe("system");
    // A tool post into r9 counts to the turn behind it: the running turn there, else ada's latest running turn.
    u.posted("ada", "r9");
    expect(u.payer("r9", [line("ada", "agent")])).toBe("p_owner");
    u.ended("ada", "dm_owner");
    u.posted("ada", "r8");
    expect(u.payer("r8", [line("ada", "agent")])).toBe("p_mia");
    u.started("ada", "r8", "guest:Beta");
    u.posted("ada", "r8");
    expect(u.payer("r8", [line("ada", "agent")])).toBe("guest:Beta");
    // With no turn running, a post changes nothing.
    u.ended("ada", "r8"); u.ended("ada", "dm_mia");
    u.posted("ada", "r7");
    expect(u.payer("r7", [line("ada", "agent")])).toBe("system");
    expect(u.payer("dm_mia", [line("ada", "agent")])).toBe("p_mia");
  });
  it("a reminder or wake with no person counts to Agents and reminders; a shared-room guest to Guests from <org>", () => {
    const { u } = setup();
    expect(u.payer("a", [line("reminder", "system")])).toBe("system");
    expect(u.payer("a", [line("wake", "system")])).toBe("system");
    expect(u.payer("a", [])).toBe("system");
    expect(u.payer("a", [line("remote", "member", "Beta")])).toBe("guest:Beta");
    expect(u.payer("a", [line("remote", "agent", "Beta")])).toBe("guest:Beta");
    expect(usagePersonName("system", () => undefined, new Map())).toBe("Agents and reminders");
    expect(usagePersonName("guest:Beta", () => undefined, new Map())).toBe("Guests from Beta");
  });
});

describe("D120: the counter", () => {
  it("adds per day, person and agent; a retry adds tokens but no turn; estimates are counted", () => {
    now = new Date("2026-12-14T10:00:00Z");
    const { store, u } = setup();
    u.count({ agentId: "ada", providerId: "openrouter", model: "openai/gpt-5", payer: "p_mia", inputTokens: 100, cacheWriteTokens: 4, cacheReadTokens: 20, outputTokens: 20, estimated: false, turn: true });
    u.count({ agentId: "ada", providerId: "openrouter", model: "openai/gpt-5", payer: "p_mia", inputTokens: 10, outputTokens: 5, estimated: true, turn: true });
    u.count({ agentId: "ada", providerId: "openrouter", model: "openai/gpt-5", payer: "p_mia", inputTokens: 1, outputTokens: 1, estimated: false, turn: false });
    expect(store.rows("2026-12-14")).toEqual([{ day: "2026-12-14", personKey: "p_mia", agentId: "ada", providerId: "openrouter", model: "openai/gpt-5", turns: 2, inputTokens: 111, cacheWriteTokens: 4, cacheReadTokens: 20, outputTokens: 26, estTurns: 1, providerAccountId: "default" }]);
    expect(store.names().get("p_mia")).toBe("Mia (member)");
    expect(store.firstDay()).toBe("2026-12-14");
  });
  it("prunes rows older than 31 days", () => {
    now = new Date("2026-10-01T10:00:00Z");
    const { store, u } = setup();
    u.count({ agentId: "ada", providerId: "openrouter", model: "openai/gpt-5", payer: "p_mia", inputTokens: 1, outputTokens: 1, estimated: false, turn: true });
    now = new Date("2026-11-01T10:00:00Z"); // day 32 after
    u.count({ agentId: "ada", providerId: "openrouter", model: "openai/gpt-5", payer: "p_mia", inputTokens: 1, outputTokens: 1, estimated: false, turn: true });
    expect(store.rows("2000-01-01").map((r) => r.day)).toEqual(["2026-11-01"]);
    now = new Date("2026-12-01T10:00:00Z"); // day 31 after 11-01: kept
    u.count({ agentId: "ada", providerId: "openrouter", model: "openai/gpt-5", payer: "p_mia", inputTokens: 1, outputTokens: 1, estimated: false, turn: true });
    expect(store.rows("2000-01-01").map((r) => r.day)).toEqual(["2026-11-01", "2026-12-01"]);
  });
  it("a person's name goes once their last row is pruned; a name still in use stays", () => {
    now = new Date("2026-10-01T10:00:00Z");
    const { store, u } = setup();
    u.count({ agentId: "ada", providerId: "openrouter", model: "openai/gpt-5", payer: "p_mia", inputTokens: 1, outputTokens: 1, estimated: false, turn: true });
    now = new Date("2026-10-20T10:00:00Z");
    u.count({ agentId: "ada", providerId: "openrouter", model: "openai/gpt-5", payer: "p_owner", inputTokens: 1, outputTokens: 1, estimated: false, turn: true });
    expect([...store.names().keys()].sort()).toEqual(["p_mia", "p_owner"]);
    now = new Date("2026-11-05T10:00:00Z"); // Mia's 10-01 row is past 31 days; the owner's 10-20 row is not
    u.count({ agentId: "ada", providerId: "openrouter", model: "openai/gpt-5", payer: "system", inputTokens: 1, outputTokens: 1, estimated: false, turn: true });
    expect(store.names().has("p_mia")).toBe(false);
    expect(store.names().get("p_owner")).toBe("Owner");
  });
  it("a table from a build without the model is rebuilt with its rows kept", () => {
    const dir = mkdtempSync(join(tmpdir(), "d120-old-"));
    const db = new DatabaseSync(join(dir, "orcie.db"));
    db.exec(`CREATE TABLE usage_by_person (workspace_id TEXT NOT NULL, day TEXT NOT NULL, person_key TEXT NOT NULL, agent_id TEXT NOT NULL,
      turns INTEGER NOT NULL DEFAULT 0, input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0, est_turns INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (workspace_id, day, person_key, agent_id));
      INSERT INTO usage_by_person VALUES ('w1', '2026-12-14', 'p_mia', 'ada', 2, 30, 4, 1);`);
    db.close();
    const store = openSqliteUsage(dir, "w1");
    expect(store.rows("2000-01-01")).toEqual([{ day: "2026-12-14", personKey: "p_mia", agentId: "ada", providerId: "", model: "", turns: 2, inputTokens: 30, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 4, estTurns: 1, providerAccountId: "default" }]);
    store.add({ day: "2026-12-14", personKey: "p_mia", agentId: "ada", providerId: "claude", model: "sonnet", turns: 1, inputTokens: 1, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 1, estTurns: 0 });
    expect(store.rows("2000-01-01")).toHaveLength(2);
    store.close();
    const again = openSqliteUsage(dir, "w1");
    expect(again.rows("2000-01-01")).toHaveLength(2);
    again.close();
  });
  it("#374: a table from before the cache buckets keeps its rows, old input_tokens in input and cache buckets 0", () => {
    const dir = mkdtempSync(join(tmpdir(), "d374-old-"));
    const db = new DatabaseSync(join(dir, "orcie.db"));
    db.exec(`CREATE TABLE usage_by_person (workspace_id TEXT NOT NULL, day TEXT NOT NULL, person_key TEXT NOT NULL, agent_id TEXT NOT NULL,
      provider_id TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '',
      turns INTEGER NOT NULL DEFAULT 0, input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0, est_turns INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (workspace_id, day, person_key, agent_id, provider_id, model));
      INSERT INTO usage_by_person VALUES ('w1', '2026-12-14', 'p_mia', 'ada', 'claude', 'sonnet', 2, 30, 4, 1);`);
    db.close();
    const store = openSqliteUsage(dir, "w1");
    expect(store.rows("2000-01-01")).toEqual([{ day: "2026-12-14", personKey: "p_mia", agentId: "ada", providerId: "claude", model: "sonnet", turns: 2, inputTokens: 30, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 4, estTurns: 1, providerAccountId: "default" }]);
    store.add({ day: "2026-12-14", personKey: "p_mia", agentId: "ada", providerId: "claude", model: "sonnet", turns: 1, inputTokens: 10, cacheWriteTokens: 2, cacheReadTokens: 5, outputTokens: 1, estTurns: 0 });
    expect(store.rows("2000-01-01")[0]).toMatchObject({ turns: 3, inputTokens: 40, cacheWriteTokens: 2, cacheReadTokens: 5, outputTokens: 5, estTurns: 1 });
    store.close();
  });
  it("the table holds no text and no conversation id (schema)", () => {
    const { dir, store } = setup();
    store.close();
    const db = new DatabaseSync(join(dir, "orcie.db"));
    const cols = (t: string) => (db.prepare(`PRAGMA table_info(${t})`).all() as Array<{ name: string }>).map((c) => c.name).sort();
    expect(cols("usage_by_person")).toEqual(["agent_id", "cache_read_tokens", "cache_write_tokens", "day", "est_turns", "input_tokens", "model", "output_tokens", "person_key", "provider_account_id", "provider_id", "turns", "workspace_id"]);
    expect(cols("usage_names")).toEqual(["name", "person_key", "workspace_id"]);
    db.close();
  });
});

describe("D120: the view", () => {
  const rows: UsageRow[] = [
    { day: "2026-12-14", personKey: "p_mia", agentId: "ada", providerId: "openrouter", model: "anthropic/claude-sonnet-4.5", turns: 2, inputTokens: 1_000_000, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 100_000, estTurns: 0 },
    { day: "2026-12-13", personKey: "p_mia", agentId: "bea", providerId: "claude", model: "sonnet", turns: 1, inputTokens: 10, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 10, estTurns: 1 },
    { day: "2026-12-14", personKey: "system", agentId: "ada", providerId: "openrouter", model: "anthropic/claude-sonnet-4.5", turns: 3, inputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 0, estTurns: 0 },
    { day: "2026-12-14", personKey: "p_mia", agentId: "cy", providerId: "openrouter", model: "some/unpriced", turns: 1, inputTokens: 5, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 5, estTurns: 0 },
  ];
  const agents: Record<string, { name: string; providerId: string; model: string }> = {
    ada: { name: "Ada", providerId: "openrouter", model: "anthropic/claude-sonnet-4.5" },
    bea: { name: "Bea", providerId: "claude", model: "sonnet" },
    cy: { name: "Cy", providerId: "openrouter", model: "some/unpriced" },
  };
  it("sums per person, per agent and per pair; cost for API-key providers, included for subscriptions, null when unpriced", () => {
    const v = usageView("7d", rows, "2026-12-01", (id) => agents[id], (k) => usagePersonName(k, (x) => (x === "p_mia" ? "Mia (member)" : undefined), new Map()));
    expect(v.since).toBe("2026-12-01");
    expect(v.people.map((p) => [p.name, p.turns])).toEqual([["Mia (member)", 4], ["Agents and reminders", 3]]);
    const mia = v.people.find((p) => p.key === "p_mia")!;
    expect(mia).toMatchObject({ inputTokens: 1_000_015, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 100_015, legacyTokens: 1_100_030, pricedTokens: 1_100_030, estTurns: 1, included: true, costUsd: null }); // Cy has no price
    const ada = v.agents.find((a) => a.key === "ada")!;
    expect(ada).toMatchObject({ name: "Ada", turns: 5, costUsd: 4.5 }); // 1M in × $3 + 0.1M out × $15
    expect(ada.included).toBeUndefined();
    const bea = v.agents.find((a) => a.key === "bea")!;
    expect(bea.included).toBe(true);
    expect(bea).not.toHaveProperty("costUsd");
    expect(v.pairs.find((p) => p.person === "p_mia" && p.agent === "ada")).toMatchObject({ turns: 2, costUsd: 4.5 });
  });
  it("each row is priced by the model it ran on, not the agent's model now (lead on d43bb5eb); a row from before falls back", () => {
    const changed: UsageRow[] = [
      { day: "2026-12-13", personKey: "p_mia", agentId: "ada", providerId: "openrouter", model: "anthropic/claude-sonnet-4.5", turns: 1, inputTokens: 1_000_000, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 0, estTurns: 0 },
      { day: "2026-12-14", personKey: "p_mia", agentId: "ada", providerId: "openrouter", model: "openai/gpt-5", turns: 1, inputTokens: 1_000_000, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 0, estTurns: 0 },
      { day: "2026-12-14", personKey: "p_mia", agentId: "ada", providerId: "claude", model: "sonnet", turns: 1, inputTokens: 1_000_000, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 0, estTurns: 0 },
    ];
    const now = () => ({ name: "Ada", providerId: "openrouter", model: "deepseek/deepseek-chat-v3.1" });
    const v = usageView("7d", changed, undefined, now, () => "Mia");
    expect(v.agents[0]).toMatchObject({ turns: 3, costUsd: 4.25, included: true }); // $3 + $1.25, and the subscription turn
    const old = usageView("7d", [{ ...changed[0]!, providerId: "", model: "" }], undefined, now, () => "Mia");
    expect(old.agents[0]).toMatchObject({ costUsd: 0.25 }); // deepseek, the agent's model now
  });
  it("a local agent whose ran id differs from its set model gets no ranDiffers (#558: the CLI reports the alias); a claude one does", () => {
    const row = (providerId: string): UsageRow => ({ day: "2026-12-14", personKey: "p_mia", agentId: "ada", providerId, model: "qwen3-30b-a3b", turns: 1, inputTokens: 1, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 1, estTurns: 0 });
    const view = (providerId: string) => usageView("7d", [row(providerId)], undefined, () => ({ name: "Ada", providerId, model: "qwen" }), () => "Mia").agents[0]!;
    expect(view("local")).toMatchObject({ ranModel: "qwen3-30b-a3b" });
    expect(view("local")).not.toHaveProperty("ranDiffers");
    expect(view("claude")).toMatchObject({ ranDiffers: true });
  });
  it("the range starts today, 6 days back, or 29 days back (UTC)", () => {
    const at = new Date("2026-12-14T23:59:00Z");
    expect(usageFromDay("today", at)).toBe("2026-12-14");
    expect(usageFromDay("7d", at)).toBe("2026-12-08");
    expect(usageFromDay("30d", at)).toBe("2026-11-15");
  });
  it("#374: sums the four buckets with legacy and priced totals; cost weights cache at the input rate's 1.25x/0.1x", () => {
    const v = usageView("today", [{ day: "2026-12-14", personKey: "p_mia", agentId: "ada", providerId: "openrouter", model: "anthropic/claude-sonnet-4.5", turns: 1, inputTokens: 1_000_000, cacheWriteTokens: 400_000, cacheReadTokens: 2_000_000, outputTokens: 100_000, estTurns: 0 }], undefined,
      () => ({ name: "Ada", providerId: "openrouter", model: "anthropic/claude-sonnet-4.5" }), () => "Mia");
    // legacy = 1M + 100k + 400k = 1.5M; priced = 1M + 100k + 1.25*400k + 0.1*2M = 1.8M; cost = (1.7M*$3 + 0.1M*$15)/1M = $6.60.
    expect(v.agents[0]).toMatchObject({ inputTokens: 1_000_000, cacheWriteTokens: 400_000, cacheReadTokens: 2_000_000, outputTokens: 100_000, legacyTokens: 1_500_000, pricedTokens: 1_800_000, costUsd: 6.6 });
    expect(v.people[0]).toMatchObject({ legacyTokens: 1_500_000, pricedTokens: 1_800_000 });
    expect(v.pairs[0]).toMatchObject({ legacyTokens: 1_500_000, pricedTokens: 1_800_000 });
  });
});

describe("D120 (2229b0a2): a host agent's cost", () => {
  it("takes Claude's rule (the provider behind its model tunnel): included on a subscription", () => {
    const v = usageView("today", [{ day: "2026-12-14", personKey: "p_mia", agentId: "mac", providerId: "host", model: "sonnet", turns: 1, inputTokens: 10, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 10, estTurns: 0 }], undefined,
      () => ({ name: "Mac", providerId: "host", model: "sonnet" }), () => "Mia");
    expect(v.agents[0]).toMatchObject({ included: true });
    expect(v.agents[0]).not.toHaveProperty("costUsd");
  });
});

describe("#374: fitting retry buckets", () => {
  it("scales buckets up so the derived priced total is exactly the target, uncached input taking the remainder", () => {
    const b = fitUsageBuckets({ inputTokens: 10, cacheWriteTokens: 4, cacheReadTokens: 10, outputTokens: 6 }, 500);
    expect(b).toEqual({ inputTokens: 228, cacheWriteTokens: 91, cacheReadTokens: 227, outputTokens: 136 });
    expect(b.inputTokens + b.outputTokens + Math.round(1.25 * b.cacheWriteTokens + 0.1 * b.cacheReadTokens)).toBe(500);
    expect(fitUsageBuckets({ inputTokens: 10, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 6 }, 500)).toEqual({ inputTokens: 312, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 188 });
    expect(fitUsageBuckets({ inputTokens: 1, cacheWriteTokens: 1, cacheReadTokens: 0, outputTokens: 0 }, 2)).toEqual({ inputTokens: 1, cacheWriteTokens: 1, cacheReadTokens: 0, outputTokens: 0 });
    expect(fitUsageBuckets({ inputTokens: 0, cacheWriteTokens: 100, cacheReadTokens: 100, outputTokens: 50 }, 300)).toMatchObject({ inputTokens: 0 });
  });
});

describe("#393: agents[].daily", () => {
  const ag = (id: string) => (id === "ada" ? { name: "Ada", providerId: "claude", model: "sonnet" } : undefined);
  const who = (k: string) => k;
  const row = (day: string, agentId: string, inputTokens: number): UsageRow => ({ day, personKey: "p_mia", agentId, providerId: "claude", model: "sonnet", turns: 1, inputTokens, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 0, estTurns: 0 });
  const at = new Date("2026-12-14T10:00:00Z");
  it("7d: exactly 7 UTC days, oldest first, gaps are 0, rows of one day sum", () => {
    const v = usageView("7d", [row("2026-12-14", "ada", 5), row("2026-12-14", "ada", 7), row("2026-12-10", "ada", 100)], undefined, ag, who, at);
    expect(v.agents[0]!.daily).toEqual([
      { day: "2026-12-08", pricedTokens: 0 }, { day: "2026-12-09", pricedTokens: 0 }, { day: "2026-12-10", pricedTokens: 100 }, { day: "2026-12-11", pricedTokens: 0 },
      { day: "2026-12-12", pricedTokens: 0 }, { day: "2026-12-13", pricedTokens: 0 }, { day: "2026-12-14", pricedTokens: 12 },
    ]);
  });
  it("30d has 30 entries; today and a call without `now` have none", () => {
    expect(usageView("30d", [row("2026-12-14", "ada", 1)], undefined, ag, who, at).agents[0]!.daily).toHaveLength(30);
    expect(usageView("today", [row("2026-12-14", "ada", 1)], undefined, ag, who, at).agents[0]).not.toHaveProperty("daily");
  });
  it("a turn counted just before and just after midnight UTC lands in the right day", () => {
    const store = openSqliteUsage(tmp(), "default");
    const t = { v: new Date("2026-12-13T23:59:59Z") };
    const u = createUsageCounter({ store, now: () => t.v, personKey: (s) => s });
    const c = { agentId: "ada", providerId: "claude", model: "sonnet", payer: "p_mia", outputTokens: 0, estimated: false, turn: true } as const;
    u.count({ ...c, inputTokens: 3 });
    t.v = new Date("2026-12-14T00:00:01Z");
    u.count({ ...c, inputTokens: 20 });
    const v = usageView("7d", store.rows("2026-12-08"), undefined, ag, who, t.v);
    const d = v.agents[0]!.daily!;
    expect(d.at(-2)).toEqual({ day: "2026-12-13", pricedTokens: 3 });
    expect(d.at(-1)).toEqual({ day: "2026-12-14", pricedTokens: 20 });
  });
});

describe("#454: agents[].ranModel, ranProviderId and ranDiffers", () => {
  const row = (o: Partial<UsageRow>): UsageRow => ({ day: "2026-12-14", personKey: "p_mia", agentId: "ada", providerId: "claude", model: "sonnet", turns: 1, inputTokens: 10, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 10, estTurns: 0, ...o });
  const view = (rows: UsageRow[], set: { providerId: string; model: string }) => usageView("7d", rows, undefined, () => ({ name: "Ada", ...set }), () => "Mia").agents[0]!;
  it("takes the latest day's provider and model, and flags it only when it differs from what the agent is set to", () => {
    const v = view([row({ day: "2026-12-10", model: "opus" }), row({ day: "2026-12-13", model: "sonnet" })], { providerId: "claude", model: "opus" });
    expect(v).toMatchObject({ ranModel: "sonnet", ranProviderId: "claude", ranDiffers: true });
    expect(view([row({})], { providerId: "claude", model: "sonnet" })).not.toHaveProperty("ranDiffers");
  });
  it("on the same day takes the row with most turns", () => {
    expect(view([row({ model: "haiku", turns: 1 }), row({ model: "opus", turns: 4 })], { providerId: "claude", model: "opus" })).toMatchObject({ ranModel: "opus" });
  });
  it("does not flag aliases of one model: sonnet vs claude-sonnet-5-5, vendor prefixes, host vs claude", () => {
    expect(view([row({ model: "claude-sonnet-5-5" })], { providerId: "claude", model: "sonnet" })).not.toHaveProperty("ranDiffers");
    expect(view([row({ providerId: "openrouter", model: "anthropic/claude-sonnet-4.5" })], { providerId: "openrouter", model: "anthropic/claude-sonnet-4.5" })).not.toHaveProperty("ranDiffers");
    expect(view([row({ providerId: "host" })], { providerId: "claude", model: "sonnet" })).not.toHaveProperty("ranDiffers");
  });
  it("flags another family and another provider", () => {
    expect(view([row({ model: "claude-sonnet-5-5" })], { providerId: "claude", model: "opus" })).toHaveProperty("ranDiffers", true);
    expect(view([row({ providerId: "claude", model: "sonnet" })], { providerId: "openrouter", model: "anthropic/claude-sonnet-4.5" })).toHaveProperty("ranDiffers", true);
    expect(view([row({ providerId: "deepseek", model: "deepseek-flash" })], { providerId: "deepseek", model: "deepseek-v4-pro" })).toHaveProperty("ranDiffers", true);
  });
  it("flags two full ids that differ only by version, but a bare alias matches every version", () => {
    expect(view([row({ model: "claude-sonnet-4-5" })], { providerId: "claude", model: "claude-sonnet-5-5" })).toHaveProperty("ranDiffers", true);
    expect(view([row({ model: "claude-sonnet-4-5" })], { providerId: "claude", model: "sonnet" })).not.toHaveProperty("ranDiffers");
    expect(view([row({ model: "sonnet" })], { providerId: "claude", model: "claude-sonnet-5-5" })).not.toHaveProperty("ranDiffers");
    expect(view([row({ model: "claude-sonnet-5-5" })], { providerId: "claude", model: "claude-sonnet-5-5" })).not.toHaveProperty("ranDiffers");
  });
  it("leaves out ranModel when the provider is set but the model is empty", () => {
    const v = view([row({ model: "" })], { providerId: "claude", model: "opus" });
    expect(v).toMatchObject({ ranProviderId: "claude" }); expect(v).not.toHaveProperty("ranModel"); expect(v).not.toHaveProperty("ranDiffers");
  });
  it("says nothing for rows from before the model was kept, or an agent with no turns", () => {
    const v = view([row({ providerId: "", model: "" })], { providerId: "claude", model: "opus" });
    expect(v).not.toHaveProperty("ranModel"); expect(v).not.toHaveProperty("ranDiffers");
    expect(view([row({ turns: 0 })], { providerId: "claude", model: "opus" })).not.toHaveProperty("ranModel");
  });
});

describe("#474: usage rows carry the provider account", () => {
  it("counts per account (Default when none), and a table from before the column keeps its rows as Default", () => {
    now = new Date("2026-12-14T10:00:00Z");
    const { store, u } = setup();
    const base = { agentId: "ada", providerId: "claude", model: "opus", payer: "p_owner", inputTokens: 1, outputTokens: 1, estimated: false, turn: true };
    u.count({ ...base });
    u.count({ ...base, providerAccountId: "a1" });
    u.count({ ...base, providerAccountId: "a1" });
    const rows = store.rows("2026-12-01");
    expect(rows.map((r) => [r.providerAccountId, r.turns]).sort()).toEqual([["a1", 2], ["default", 1]]);
  });
});

describe("#454: usage per model that ran", () => {
  const r = (model: string, out: number, turns: number, providerId = "host") => ({ day: "2026-12-14", personKey: "p_mia", agentId: "mac", providerId, model, turns, inputTokens: 10 * out, cacheWriteTokens: 0, cacheReadTokens: 5, outputTokens: out, estTurns: 0 });
  it("models lists each model's tokens and turns, most priced tokens first, summing days and people", () => {
    const rows = [r("sonnet", 100, 2), { ...r("sonnet", 50, 1), day: "2026-12-13", personKey: "p_owner" }, r("claude-opus-4-1", 400, 1)];
    const v = usageView("7d", rows, undefined, () => ({ name: "Mac", providerId: "host", model: "sonnet" }), () => "Mia");
    expect(v.agents[0]!.models).toEqual([
      { model: "claude-opus-4-1", providerId: "host", tokens: { inputTokens: 4000, cacheWriteTokens: 0, cacheReadTokens: 5, outputTokens: 400, legacyTokens: 4400, pricedTokens: 4401 }, turns: 1 },
      { model: "sonnet", providerId: "host", tokens: { inputTokens: 1500, cacheWriteTokens: 0, cacheReadTokens: 10, outputTokens: 150, legacyTokens: 1650, pricedTokens: 1651 }, turns: 3 },
    ]);
  });
  it("is absent for rows that name neither provider nor model", () => {
    const v = usageView("today", [r("", 10, 1, "")], undefined, () => ({ name: "Mac", providerId: "host", model: "sonnet" }), () => "Mia");
    expect(v.agents[0]).not.toHaveProperty("models");
  });
});
