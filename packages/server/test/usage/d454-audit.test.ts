// #454 audit (Q67, "record the model that really ran"): a turn's usage is split per model the CLI says ran, beside the model the
// agent is set to; the Agents overview flags set-X-ran-Y for 24 hours, and `turn.model_mismatch` is audited once per agent per day.
// The stream side (init, assistant, modelUsage; Codex and DeepSeek's dsh) is audited in packages/agent/test/d454-audit.test.ts.
// Author: [automapal-orcie-be]
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import type { ScriptedReply } from "../../src/adapters/fake-provider.js";

let srv: RunningServer | undefined; const dirs: string[] = [];
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const j = (r: Response) => r.json() as Promise<any>;
const u = (inputTokens: number, outputTokens: number) => ({ inputTokens, outputTokens });
const OPUS = "claude-opus-4-1-20250805", SONNET = "claude-sonnet-4-5-20250929", HAIKU = "claude-haiku-4-5";

async function start(dir: string, fakeScript: readonly ScriptedReply[]) {
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, fakeScript });
  const token = readFileSync(join(dir, "service-token"), "utf8").trim();
  const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "owner" }) });
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const me = await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }));
  const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": me.csrfToken }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  /** The test clock takes the service token, not the owner's cookie. */
  const advance = async (ms: number) => expect((await fetch(`${srv!.url}/api/test/clock`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ advanceMs: ms }) })).status).toBe(200);
  return Object.assign(call, { advance });
}
async function boot(fakeScript: readonly ScriptedReply[]) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "orcie-454a-"))); dirs.push(dir);
  const call = await start(dir, fakeScript);
  const agent = await j(await call("POST", "/api/agents", { name: "Ada", providerId: "fake", model: "sonnet" })) as { id: string; dmId: string };
  let n = 0;
  const say = async (c = call) => { expect((await c("POST", `/api/conversations/${agent.dmId}/messages`, { text: "go", clientMessageId: `m${++n}` })).status).toBe(201); await srv!.idle(); };
  const row = async (c = call, range = "today") => (await j(await c("GET", `/api/usage?range=${range}`))).agents.find((a: any) => a.key === agent.id);
  const audits = async (c = call) => (await j(await c("GET", "/api/audit?kind=turn.model_mismatch"))).entries as any[];
  const activity = async (c = call, range = "today") => (await j(await c("GET", `/api/agents/activity?range=${range}`))).agents.find((a: any) => a.agentId === agent.id);
  return { dir, call, agent, say, row, audits, activity };
}
const mins = () => { const d = new Date(); return d.getUTCHours() * 60 + d.getUTCMinutes(); };

describe("#454 audit: the model that really ran", () => {
  it("(2)(4) an agent set to sonnet whose init says opus: usage keeps opus's tokens under opus, ranModel is opus, and it is flagged and audited", async () => {
    const { row, say, audits, activity } = await boot([{ text: "a", ran: OPUS, usage: u(12, 3), models: [{ model: OPUS, ...u(12, 3) }] }]);
    await say();
    const r = await row();
    expect(r.models.map((m: any) => [m.model, m.tokens.inputTokens, m.tokens.outputTokens])).toEqual([[OPUS, 12, 3]]);
    expect(r).toMatchObject({ ranModel: OPUS, ranDiffers: true });
    expect(r.ranMismatch24h).toBe(true);
    const a = await audits();
    expect(a).toHaveLength(1);
    expect(JSON.parse(a[0].detail)).toEqual({ set: "sonnet", ran: OPUS });
    expect((await activity()).modelMismatch).toMatchObject({ set: "sonnet", ran: OPUS });
  });

  it("(2)(4) a sonnet+haiku modelUsage is split per model: each keeps its own tokens, and the set model's dated id counts as the set model", async () => {
    const { row, say } = await boot([{ text: "a", ran: SONNET, usage: u(30, 7), models: [{ model: SONNET, ...u(10, 2) }, { model: HAIKU, ...u(20, 5) }] }]);
    await say();
    const r = await row();
    expect(r.models.map((m: any) => [m.model, m.tokens.inputTokens, m.tokens.outputTokens]).sort()).toEqual([[HAIKU, 20, 5], ["sonnet", 10, 2]]);
  });

  it("(2) the mismatch is audited once per agent per UTC day, and again on the next day", async () => {
    if (mins() > 24 * 60 - 3) return; // a run within minutes of UTC midnight would cross the day between turns
    const { call, say, audits } = await boot([{ text: "a", ran: OPUS, usage: u(1, 1) }, { text: "b", ran: OPUS, usage: u(1, 1) }, { text: "c", ran: OPUS, usage: u(1, 1) }]);
    await say(); await say();
    expect(await audits()).toHaveLength(1);
    await call.advance(86_400_000);
    await say();
    expect(await audits()).toHaveLength(2);
  });

  it("(2) the overview flag lasts 24 hours: 25 hours after the last mismatch it is gone", async () => {
    const { call, say, activity, row } = await boot([{ text: "a", ran: OPUS, usage: u(1, 1) }]);
    await say();
    await call.advance(23 * 3_600_000);
    expect((await activity(call, "7d")).modelMismatch).toBeDefined();
    expect((await row(call, "7d")).ranMismatch24h).toBe(true);
    await call.advance(2 * 3_600_000);
    expect(await activity(call, "7d")).not.toHaveProperty("modelMismatch");
    expect(await row(call, "7d")).not.toHaveProperty("ranMismatch24h");
  });

  it("(2) a turn that ran the set model (its dated id) is not flagged or audited", async () => {
    const { row, say, audits } = await boot([{ text: "a", ran: SONNET, usage: u(5, 1) }]);
    await say();
    const r = await row();
    expect(r).not.toHaveProperty("ranMismatch24h");
    expect(r).not.toHaveProperty("ranDiffers");
    expect(await audits()).toEqual([]);
  });

  it.fails("(2) GAP: \"once per agent per day\" is kept in memory only, so a server restart the same day audits the same mismatch again", async () => {
    if (mins() > 24 * 60 - 3) throw new Error("too close to UTC midnight"); // keeps the GAP failing, never a false pass
    const script: ScriptedReply[] = [{ text: "a", ran: OPUS, usage: u(1, 1) }, { text: "b", ran: OPUS, usage: u(1, 1) }];
    const { dir, say, audits } = await boot(script);
    await say();
    expect(await audits()).toHaveLength(1);
    await srv!.stop(); srv = undefined;
    const again = await start(dir, script);
    await say(again);
    expect(await audits(again)).toHaveLength(1);
  });

  it("(2) the web shows it: the Agents overview reads the server's 24-hour flag, and Usage shows the ran model per row", () => {
    const web = (p: string) => readFileSync(new URL(`../../../../apps/web/src/${p}`, import.meta.url), "utf8");
    const ov = web("AgentsOverview.tsx");
    expect(ov).toMatch(/ranMismatch24h === true/);
    expect(ov).toMatch(/<RanModel line=\{\{ ranModel: shown\.ranModel, ranDiffers \}\}/);
    expect(web("UsageSection.tsx")).toMatch(/ranModel/);
  });
});
