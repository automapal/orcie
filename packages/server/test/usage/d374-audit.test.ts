// #374 audit (Q77), the server and contract side: the usage store keeps four buckets and migrates old rows, the views carry the
// buckets plus integer legacyTokens and pricedTokens, the daily budget is gated by pricedTokens, the estimated fallback goes to
// inputTokens, and /api/usage exposes every field. The runner side is in packages/agent/test/d374-audit.test.ts.
// Author: [automapal-orcie-fe]
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { usageLegacyTokens, usagePricedTokens, withUsageTotals } from "@orcie/contract";
import { openSqliteUsage } from "../../src/adapters/sqlite-usage.js";
import { usageView, type UsageRow } from "../../src/domain/usage.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import type { ScriptedReply } from "../../src/adapters/fake-provider.js";

const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
const repo = join(import.meta.dirname, "../../../..");
const src = (p: string) => readFileSync(join(repo, p), "utf8");
let srv: RunningServer | undefined;
const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "orcie-374a-")); dirs.push(d); return d; };
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const j = (r: Response) => r.json() as Promise<any>;

async function boot(fakeScript: readonly ScriptedReply[]) {
  const dir = tmp();
  const server = await startServer({ port: 0, dataDir: dir, testLogin: true, enforceDailyLimits: true, fakeScript });
  srv = server;
  const token = readFileSync(join(dir, "service-token"), "utf8").trim();
  const r = await fetch(`${server.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "owner" }) });
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const me = await j(await fetch(`${server.url}/api/session`, { headers: { cookie } }));
  const call = (method: string, path: string, body?: unknown) => fetch(`${server.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": me.csrfToken }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { server, call, get: async (p: string) => j(await call("GET", p)), send: (text: string, id: string) => call("POST", "/api/conversations/dm-echo/messages", { text, clientMessageId: id }) };
}

describe("#374 audit: store, contract, budget and API", () => {
  it("(2) the store keeps all four buckets and adds them up per row", () => {
    const store = openSqliteUsage(tmp(), "default");
    const row: UsageRow = { day: "2027-01-01", personKey: "p", agentId: "a", providerId: "claude", model: "m", turns: 1, inputTokens: 1, cacheWriteTokens: 2, cacheReadTokens: 3, outputTokens: 4, estTurns: 0 };
    store.add(row); store.add(row);
    expect(store.rows("2027-01-01")[0]).toMatchObject({ turns: 2, inputTokens: 2, cacheWriteTokens: 4, cacheReadTokens: 6, outputTokens: 8 });
    store.close();
  });

  it("(2) a pre-#374 table keeps its rows: old input_tokens is the uncached input bucket, both cache buckets 0", () => {
    const dir = tmp();
    const db = new DatabaseSync(join(dir, "orcie.db"));
    // the shape on main before #374 (model and provider kept, no cache columns, no provider account yet)
    db.exec(`CREATE TABLE usage_by_person (workspace_id TEXT NOT NULL, day TEXT NOT NULL, person_key TEXT NOT NULL, agent_id TEXT NOT NULL,
      provider_id TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '', turns INTEGER NOT NULL DEFAULT 0, input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0, est_turns INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (workspace_id, day, person_key, agent_id, provider_id, model));
      INSERT INTO usage_by_person VALUES ('default', '2027-01-01', 'p', 'a', 'claude', 'm', 3, 900, 100, 1);`);
    db.close();
    const store = openSqliteUsage(dir, "default");
    expect(store.rows("2027-01-01")).toEqual([expect.objectContaining({ turns: 3, inputTokens: 900, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 100, estTurns: 1 })]);
    store.close();
  });

  it("(2) a table from before the model was kept is rebuilt the same way (cache buckets 0)", () => {
    const dir = tmp();
    const db = new DatabaseSync(join(dir, "orcie.db"));
    db.exec(`CREATE TABLE usage_by_person (workspace_id TEXT NOT NULL, day TEXT NOT NULL, person_key TEXT NOT NULL, agent_id TEXT NOT NULL,
      turns INTEGER NOT NULL DEFAULT 0, input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0, est_turns INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (workspace_id, day, person_key, agent_id));
      INSERT INTO usage_by_person VALUES ('default', '2027-01-01', 'p', 'a', 2, 50, 5, 0);`);
    db.close();
    const store = openSqliteUsage(dir, "default");
    expect(store.rows("2027-01-01")[0]).toMatchObject({ inputTokens: 50, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 5 });
    store.close();
  });

  it("(3) legacyTokens = input + output + cacheWrite and pricedTokens = input + output + round(1.25*cacheWrite + 0.1*cacheRead), both integers", () => {
    const b = { inputTokens: 7, cacheWriteTokens: 3, cacheReadTokens: 5, outputTokens: 2 };
    expect(usageLegacyTokens(b)).toBe(12);
    expect(usagePricedTokens(b)).toBe(13); // 7 + 2 + round(3.75 + 0.5) = 13
    for (let w = 0; w < 9; w++) for (let r = 0; r < 23; r++) expect(Number.isInteger(usagePricedTokens({ inputTokens: 1, cacheWriteTokens: w, cacheReadTokens: r, outputTokens: 1 }))).toBe(true);
    expect(withUsageTotals(b)).toEqual({ ...b, legacyTokens: 12, pricedTokens: 13 });
  });

  it("(3) the person, agent, pair and per-model views carry the four buckets and both totals", () => {
    const rows: UsageRow[] = [{ day: "2027-01-01", personKey: "p", agentId: "a", providerId: "claude", model: "m", turns: 1, inputTokens: 7, cacheWriteTokens: 3, cacheReadTokens: 5, outputTokens: 2, estTurns: 0 }];
    const v = usageView("today", rows, undefined, () => ({ name: "A", providerId: "claude", model: "m" }), () => "P", new Date("2027-01-01T12:00:00Z"));
    const all = { inputTokens: 7, cacheWriteTokens: 3, cacheReadTokens: 5, outputTokens: 2, legacyTokens: 12, pricedTokens: 13 };
    expect(v.people[0]).toMatchObject(all);
    expect(v.agents[0]).toMatchObject(all);
    expect(v.pairs[0]).toMatchObject(all);
    expect(v.agents[0]!.models?.[0]?.tokens).toEqual(all);
  });

  it("(4) the daily budget is charged pricedTokens, and the limits view reports it (odd buckets round the same way)", async () => {
    const s = await boot([{ text: "spent", tools: [], usage: { inputTokens: 7, cacheWriteTokens: 3, cacheReadTokens: 5, outputTokens: 2 } }]);
    expect((await s.send("spend", "b1")).status).toBe(201);
    await s.server.idle();
    const used = (await s.get("/api/agents/echo/limits")).usedTokens;
    expect(used).toBe(13);
    expect((await s.get("/api/usage?range=today")).agents[0].pricedTokens).toBe(used);
    expect(src("packages/server/src/domain/conversation-router.ts")).toMatch(/const priced = usagePricedTokens\(usage\);\s*charge\(priced - usagePriced, 0\)/);
  });

  it("(4) with no usage event the estimate is counted in inputTokens only, marked estimated, and that is what the budget charges", async () => {
    const s = await boot([{ text: "ok", tools: [], usage: null }]);
    expect((await s.send("no usage here", "e1")).status).toBe(201);
    await s.server.idle();
    const p = (await s.get("/api/usage?range=today")).people[0];
    expect(p).toMatchObject({ estTurns: 1, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 0, legacyTokens: p.inputTokens, pricedTokens: p.inputTokens });
    expect(p.inputTokens).toBeGreaterThan(0);
    expect((await s.get("/api/agents/echo/limits")).usedTokens).toBe(p.inputTokens);
  });

  it("(5) /api/usage exposes every bucket and total; pricedTokens takes the place of the old `tokens` (a design choice, not kept as an alias)", async () => {
    const s = await boot([{ text: "x", tools: [], usage: { inputTokens: 1, cacheWriteTokens: 1, cacheReadTokens: 1, outputTokens: 1 } }]);
    await s.send("hi", "a1");
    await s.server.idle();
    const u = await s.get("/api/usage?range=today");
    for (const line of [u.people[0], u.agents[0], u.pairs[0]]) {
      for (const k of ["inputTokens", "cacheWriteTokens", "cacheReadTokens", "outputTokens", "legacyTokens", "pricedTokens"]) expect(Number.isInteger(line[k]), k).toBe(true);
      expect(line).not.toHaveProperty("tokens");
    }
  });
});
