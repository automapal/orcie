// #374: usage in four buckets (uncached input, cache write, cache read, output), legacy and priced totals, daily limits
// gated by pricedTokens, and the estimated fallback counted in inputTokens.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import type { ScriptedReply } from "../../src/adapters/fake-provider.js";

type S = { cookie: string; csrf: string; call(method: string, path: string, body?: unknown): Promise<Response> };
let srv: RunningServer | undefined;
const dirs: string[] = [];
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const j = (r: Response) => r.json() as Promise<any>;

async function boot(fakeScript: readonly ScriptedReply[]): Promise<{ dir: string; owner: S; srv: RunningServer }> {
  const dir = mkdtempSync(join(tmpdir(), "orcie-374-")); dirs.push(dir);
  const server = await startServer({ port: 0, dataDir: dir, testLogin: true, enforceDailyLimits: true, fakeScript });
  srv = server;
  const token = readFileSync(join(dir, "service-token"), "utf8").trim();
  const r = await fetch(`${server.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "owner" }) });
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const me = await j(await fetch(`${server.url}/api/session`, { headers: { cookie } }));
  const call = (method: string, path: string, body?: unknown) => fetch(`${server.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": me.csrfToken }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { dir, srv: server, owner: { cookie, csrf: me.csrfToken, call } };
}
const get = async (s: S, path: string) => j(await s.call("GET", path));
const send = async (s: S, text: string, id: string) => s.call("POST", "/api/conversations/dm-echo/messages", { text, clientMessageId: id });

describe("#374 usage buckets", () => {
  it("stores and exposes the four buckets with legacy/priced totals, and the daily limit is gated by pricedTokens", async () => {
    const { srv: server, owner: s } = await boot([
      { text: "spent", tools: [], usage: { inputTokens: 400, cacheWriteTokens: 1_600, cacheReadTokens: 4_000, outputTokens: 200 } },
      "should not run",
    ]);
    expect((await s.call("PUT", "/api/agents/echo/limits", { dailyTokens: 2_500 })).status).toBe(200);
    expect((await send(s, "spend", "u1")).status).toBe(201);
    await server.idle();
    // priced = 400 + 200 + 1.25*1600 + 0.1*4000 = 3000; legacy = 400 + 200 + 1600 = 2200; raw input+output = 600.
    const limits = await get(s, "/api/agents/echo/limits");
    expect(limits).toMatchObject({ usedTokens: 3_000, overLimit: "tokens" });
    const usage = await get(s, "/api/usage?range=today");
    expect(usage.people[0]).toMatchObject({ turns: 1, estTurns: 0, inputTokens: 400, cacheWriteTokens: 1_600, cacheReadTokens: 4_000, outputTokens: 200, legacyTokens: 2_200, pricedTokens: 3_000 });
    expect(usage.agents[0]).toMatchObject({ key: "echo", turns: 1, inputTokens: 400, cacheWriteTokens: 1_600, cacheReadTokens: 4_000, outputTokens: 200, legacyTokens: 2_200, pricedTokens: 3_000 });
    expect(usage.pairs[0]).toMatchObject({ person: expect.any(String), agent: "echo", legacyTokens: 2_200, pricedTokens: 3_000 });
    // legacy (2200) and raw input+output (600) are below the 2500 limit, so only priced gating stops the next turn.
    await send(s, "again", "u2");
    await server.idle();
    const texts = ((await get(s, "/api/conversations/dm-echo/messages")).messages as any[]).map((m) => `${m.senderRole}:${m.text}`);
    expect(texts.at(-1)).toContain("echo reached its daily token limit (2,500)");
    expect(texts).not.toContain("agent:should not run");
  });
  it("without a usage event, the estimated fallback goes to inputTokens (output and cache buckets 0) and is marked estimated", async () => {
    const { srv: server, owner: s } = await boot([{ text: "ok", tools: [], usage: null }]);
    expect((await send(s, "hello fallback", "f1")).status).toBe(201);
    await server.idle();
    const usage = await get(s, "/api/usage?range=today");
    const p = usage.people[0];
    expect(p).toMatchObject({ turns: 1, estTurns: 1, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 0 });
    expect(p.inputTokens).toBeGreaterThan(0);
    expect(p.legacyTokens).toBe(p.inputTokens);
    expect(p.pricedTokens).toBe(p.inputTokens);
    expect((await get(s, "/api/agents/echo/limits")).usedTokens).toBe(p.inputTokens);
  });
});
