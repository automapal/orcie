// Per-agent pause and daily limits (spec 06.2), through the server with the fake provider ("echo").
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi, afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { checkLimitsBody, nextReset, overLimit, utcDay } from "../../src/domain/budget.js";

// the slowest end-to-end files: these start real servers, so a loaded host needs more than the 20 s default
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let dir: string; let srv: RunningServer;
let now = Date.parse("2026-12-04T10:00:00Z");
const clock = { now: () => new Date(now) };
const j = (r: Response) => r.json() as Promise<any>;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "orcie-lim-"));
  now = Date.parse("2026-12-04T10:00:00Z");
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, enforceDailyLimits: true, clock });
});
afterEach(async () => { await srv.stop(); rmSync(dir, { recursive: true, force: true }); });

async function login() {
  const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` }, body: JSON.stringify({ as: "owner" }) });
  const cookie = (r.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
  return { cookie, csrf: (await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }))).csrfToken as string };
}
type S = { cookie: string; csrf: string };
const send = (s: S, method: string, path: string, body?: unknown) =>
  fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const get = async (s: S, path: string) => j(await fetch(`${srv.url}${path}`, { headers: { cookie: s.cookie } }));
let n = 0;
const say = async (s: S, text: string) => { await send(s, "POST", "/api/conversations/dm-echo/messages", { text, clientMessageId: `m${++n}` }); await srv.idle(); };
const texts = async (s: S) => ((await get(s, "/api/conversations/dm-echo/messages")).messages as any[]).map((m) => `${m.senderRole}:${m.text}`);
const audit = async (s: S, kind: string) => ((await get(s, `/api/audit?kind=${kind}`)).entries as any[]).map((e) => e.detail);

describe("per-agent pause (spec 06.2)", () => {
  it("stops the agent at any autonomy level, survives a restart, and resume delivers once", async () => {
    let s = await login();
    expect((await fetch(`${srv.url}/api/agents/echo/pause`, { method: "POST", headers: { "content-type": "application/json", cookie: s.cookie }, body: "{}" })).status).toBe(403);
    expect((await send(s, "POST", "/api/agents/echo/pause", { x: 1 })).status).toBe(400);
    expect((await send(s, "POST", "/api/agents/nobody/pause", {})).status).toBe(404);
    const p = await j(await send(s, "POST", "/api/agents/echo/pause", {}));
    expect(p).toMatchObject({ agentId: "echo", paused: true, autonomy: "off" });
    await send(s, "POST", "/api/agents/echo/pause", {}); // a repeat: no audit row
    expect((await get(s, "/api/agents")).agents.find((a: any) => a.id === "echo").paused).toBe(true);
    await say(s, "hello while paused");
    expect(await texts(s)).toEqual(["owner:hello while paused"]);
    // Survives a restart.
    await srv.stop(); srv = await startServer({ port: 0, dataDir: dir, testLogin: true, enforceDailyLimits: true, clock }); s = await login();
    await say(s, "still there?");
    expect((await texts(s)).length).toBe(2);
    // Pause all on and off does not lift it.
    await send(s, "POST", "/api/pause", {}); await send(s, "POST", "/api/resume", {}); await srv.idle();
    expect((await texts(s)).length).toBe(2);
    // Resume while Pause all is on wakes nothing; the global resume then delivers.
    await send(s, "POST", "/api/pause", {});
    expect((await j(await send(s, "POST", "/api/agents/echo/resume", {}))).paused).toBe(false);
    await srv.idle();
    expect((await texts(s)).length).toBe(2);
    await send(s, "POST", "/api/resume", {}); await srv.idle();
    const after = await texts(s);
    expect(after.length).toBe(3);
    expect(after[2]).toMatch(/^agent:/);
    expect(await audit(s, "agent.pause")).toEqual(["cancelled 0 running turn(s)"]);
    expect(await audit(s, "agent.resume")).toEqual(["resumed"]);
  });

  it("D42: changing autonomy never lifts a pause", async () => {
    const s = await login();
    await send(s, "POST", "/api/agents/echo/pause", {});
    await send(s, "PUT", "/api/agents/echo/autonomy", { level: "supervised" });
    await send(s, "PUT", "/api/agents/echo/autonomy", { level: "off" });
    await say(s, "hi");
    expect((await texts(s)).length).toBe(1);
    expect((await get(s, "/api/agents/echo/limits")).paused).toBe(true);
  });
});

describe("daily limits (spec 06.2)", () => {
  it("checks the body, audits real changes once, and shows usage", async () => {
    const s = await login();
    const v = await get(s, "/api/agents/echo/limits");
    expect(v).toMatchObject({ dailyTokens: null, dailyActions: null, effectiveDailyTokens: 5_000_000, effectiveDailyActions: 1000, usedTokens: 0, usedActions: 0, resetsAt: "2026-12-05T00:00:00.000Z" });
    for (const bad of [{}, { x: 1 }, { dailyTokens: 999 }, { dailyTokens: 1.5 }, { dailyActions: 0 }, { dailyActions: "5" }, { dailyActions: 100_001 }]) {
      const r = await send(s, "PUT", "/api/agents/echo/limits", bad);
      expect([r.status, (await j(r)).code], JSON.stringify(bad)).toEqual([400, "bad_limits"]);
    }
    expect((await send(s, "PUT", "/api/agents/nobody/limits", { dailyActions: 5 })).status).toBe(404);
    expect((await j(await send(s, "PUT", "/api/agents/echo/limits", { dailyActions: 50 }))).dailyActions).toBe(50);
    await send(s, "PUT", "/api/agents/echo/limits", { dailyActions: 50 });
    await send(s, "PUT", "/api/agents/echo/limits", { dailyActions: null });
    expect(await audit(s, "agent.limits")).toEqual(["tokens default, actions 50 -> tokens default, actions default", "tokens default, actions default -> tokens default, actions 50"]);
    await say(s, "count me");
    expect((await get(s, "/api/agents/echo/limits")).usedTokens).toBeGreaterThan(0);
  });

  it("at the limit no turn starts and the DM says so once; a raised limit or a new UTC day releases the agent", async () => {
    const s = await login();
    await send(s, "PUT", "/api/agents/echo/limits", { dailyTokens: 1000 });
    for (let i = 0; i < 6 && (await get(s, "/api/agents/echo/limits")).overLimit === undefined; i++) await say(s, `burn ${i} ${"x".repeat(200)}`);
    expect((await get(s, "/api/agents/echo/limits")).overLimit).toBe("tokens");
    expect((await get(s, "/api/agents")).agents.find((a: any) => a.id === "echo").overLimit).toBe("tokens");
    const before = (await texts(s)).length;
    await say(s, "over the limit");
    await say(s, "and again");
    const t = await texts(s);
    expect(t.slice(before)).toEqual(["owner:over the limit", "system:echo reached its daily token limit (1,000) for 2026-12-04 and stopped. It continues at 00:00 UTC, or when you raise the limit.", "owner:and again"]);
    // Commander 3b: the stop carries its code and the agent, for the owner's "Open its limits" button.
    const stop = ((await get(s, "/api/conversations/dm-echo/messages")).messages as any[]).filter((m) => m.senderRole === "system").at(-1);
    expect([stop.noticeCode, stop.noticeAgentId]).toEqual(["budget-stop", "echo"]);
    // A raise that stays below today's usage wakes nothing and posts no second notice.
    const used = (await get(s, "/api/agents/echo/limits")).usedTokens as number;
    if (used > 1001) {
      await send(s, "PUT", "/api/agents/echo/limits", { dailyTokens: used - 1 });
      await srv.idle();
      expect((await texts(s)).filter((x) => x.startsWith("system:")).length).toBe(1);
      expect((await texts(s)).at(-1)).toBe("owner:and again");
    }
    // A raised limit wakes it once, where it has unread messages.
    await send(s, "PUT", "/api/agents/echo/limits", { dailyTokens: 100_000_000 });
    await srv.idle();
    expect((await texts(s)).at(-1)).toMatch(/^agent:/);
    // Back to the low limit: stopped again; the next UTC day releases it on the timer.
    await send(s, "PUT", "/api/agents/echo/limits", { dailyTokens: 1000 });
    await say(s, "late");
    expect((await texts(s)).at(-1)).toBe("owner:late");
    now = Date.parse("2026-12-05T00:00:05Z");
    await new Promise((r) => setTimeout(r, 5600)); // the server checks every 5 s
    await srv.idle();
    expect((await texts(s)).at(-1)).toMatch(/^agent:/);
  }, 20_000);
});

describe("running turns", () => {
  const ctl = (path: string, body?: unknown) => fetch(`${srv.url}${path}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });

  it("pausing cancels a running turn within 5 s and nothing from it is posted", async () => {
    const s = await login();
    await ctl("/api/test/block");
    await send(s, "POST", "/api/conversations/dm-echo/messages", { text: "long job", clientMessageId: "lj" });
    await new Promise((r) => setTimeout(r, 100));
    const t0 = Date.now();
    await send(s, "POST", "/api/agents/echo/pause", {});
    await ctl("/api/test/release");
    await srv.idle();
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(await texts(s)).toEqual(["owner:long job"]);
    expect(await audit(s, "agent.pause")).toEqual(["cancelled 1 running turn(s)"]);
  });

  it("the action limit cancels a turn mid-way: nothing posted, the message stays unread, the DM says why", async () => {
    const s = await login();
    await send(s, "PUT", "/api/agents/echo/limits", { dailyActions: 2 });
    await ctl("/api/test/script", { replies: [{ text: "did three things", tools: [{ name: "list_reminders", args: {} }, { name: "list_reminders", args: {} }, { name: "list_reminders", args: {} }] }] });
    await say(s, "do three things");
    const t = await texts(s);
    expect(t).toEqual(["owner:do three things", "system:echo reached its daily action limit (2 tool calls) for 2026-12-04 and stopped. It continues at 00:00 UTC, or when you raise the limit."]);
    expect((await get(s, "/api/agents/echo/limits")).usedActions).toBe(2);
    await send(s, "PUT", "/api/agents/echo/limits", { dailyActions: 100 });
    await srv.idle();
    expect((await texts(s)).at(-1)).toMatch(/^agent:/); // the unread message is answered after the raise
  });
});

describe("budget helpers", () => {
  it("UTC day, reset, which limit, and the body check", () => {
    const d = new Date("2026-12-04T23:59:59Z");
    expect(utcDay(d)).toBe("2026-12-04");
    expect(nextReset(d)).toBe("2026-12-05T00:00:00.000Z");
    expect(overLimit({ tokens: 10, actions: 5 }, { tokens: 10, actions: 5 })).toBe("actions");
    expect(overLimit({ tokens: 10, actions: 4 }, { tokens: 10, actions: 5 })).toBe("tokens");
    expect(overLimit({ tokens: 9, actions: 4 }, { tokens: 10, actions: 5 })).toBeUndefined();
    expect(checkLimitsBody({ dailyTokens: null, dailyActions: 3 })).toEqual({ ok: true, value: { dailyTokens: null, dailyActions: 3 } });
    expect(checkLimitsBody({ dailyTokens: Number.NaN }).ok).toBe(false);
  });
});

describe("#421: daily limits are off by default", () => {
  it("an agent over its token limit still answers, with no notice; usage is still counted", async () => {
    await srv.stop(); srv = await startServer({ port: 0, dataDir: dir, testLogin: true, clock });
    const s = await login();
    await send(s, "PUT", "/api/agents/echo/limits", { dailyTokens: 1000 });
    for (let i = 0; i < 6; i++) await say(s, `burn ${i} ${"x".repeat(200)}`);
    const v = await get(s, "/api/agents/echo/limits");
    expect(v.usedTokens).toBeGreaterThan(1000);
    expect(v).toMatchObject({ limitsOff: true });
    expect(v.overLimit).toBeUndefined();
    expect((await get(s, "/api/agents")).agents.find((a: any) => a.id === "echo").overLimit).toBeUndefined();
    await say(s, "still here?");
    const t = await texts(s);
    expect(t.at(-1)).toMatch(/^agent:/);
    expect(t.filter((x) => /limit/i.test(x) && x.startsWith("system:"))).toEqual([]);
  });
});
