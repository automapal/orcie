// #454: the model a turn really ran on (from the CLI stream) is split per model in usage, a different one is audited once per
// agent per day, and the Agents overview row shows it for 24 hours. Author: automapal-orcie-be-2.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { FakeProvider, type ScriptedReply } from "../../src/adapters/fake-provider.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";

let srv: RunningServer | undefined; const dirs: string[] = [];
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const j = (r: Response) => r.json() as Promise<any>;
async function boot(fakeScript: readonly ScriptedReply[], providerId = "fake") {
  const dir = mkdtempSync(join(tmpdir(), "orcie-454-")); dirs.push(dir);
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, fakeScript, ...(providerId === "fake" ? {} : { providers: (() => { const r = createProviderRegistry(), f = new FakeProvider("fake"), l = new FakeProvider("local"); f.script(fakeScript); l.script(fakeScript); r.register(f); r.register(l); return r; })() }) });
  const token = readFileSync(join(dir, "service-token"), "utf8").trim();
  const r = await fetch(`${srv.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "owner" }) });
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const me = await j(await fetch(`${srv.url}/api/session`, { headers: { cookie } }));
  const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": me.csrfToken }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const agent = await j(await call("POST", "/api/agents", { name: "Ada", providerId: "fake", model: "sonnet" })) as { id: string; dmId: string };
  if (providerId !== "fake") { const { DatabaseSync } = await import("node:sqlite"); const db = new DatabaseSync(join(dir, "orcie.db")); db.prepare("UPDATE agents SET provider_id=? WHERE id=?").run(providerId, agent.id); db.close(); } // a local agent needs an endpoint account to hire; the row is switched after
  let n = 0;
  const say = async () => { expect((await call("POST", `/api/conversations/${agent.dmId}/messages`, { text: "go", clientMessageId: `m${++n}` })).status).toBe(201); await srv!.idle(); };
  return { call, agent, say };
}
const u = (inputTokens: number, outputTokens: number) => ({ inputTokens, outputTokens });

describe("#454 per-model usage", () => {
  it("splits a turn's usage per model, the set model's id kept for a match, and audits a different model once per day", async () => {
    const { call, agent, say } = await boot([
      { text: "a", ran: "claude-sonnet-4-5-20250929", usage: u(30, 7), models: [{ model: "claude-sonnet-4-5-20250929", ...u(10, 2) }, { model: "claude-haiku-4-5", ...u(20, 5) }] },
      { text: "b", ran: "claude-haiku-4-5", usage: u(4, 1), models: [{ model: "claude-haiku-4-5", ...u(4, 1) }] },
    ]);
    await say(); await say();
    const usage = await j(await call("GET", "/api/usage?range=today"));
    const row = usage.agents.find((a: any) => a.key === agent.id);
    expect(row.turns).toBe(2);
    expect(row.models.map((m: any) => [m.model, m.tokens.inputTokens, m.tokens.outputTokens, m.turns])).toEqual([["claude-haiku-4-5", 24, 6, 2], ["sonnet", 10, 2, 0]]);
    const audit = (await j(await call("GET", "/api/audit?kind=turn.model_mismatch"))).entries as any[];
    expect(audit).toHaveLength(1);
    expect(JSON.parse(audit[0].detail)).toEqual({ set: "sonnet", ran: "claude-haiku-4-5" });
    expect(row.ranMismatch24h).toBe(true);
    const act = (await j(await call("GET", "/api/agents/activity?range=today"))).agents.find((a: any) => a.agentId === agent.id);
    expect(act.modelMismatch).toMatchObject({ set: "sonnet", ran: "claude-haiku-4-5", lastAt: audit[0].at });
  });
  it("a local agent whose ran id differs gets no audit and no ranMismatch24h (#558: the CLI reports the alias)", async () => {
    const { call, agent, say } = await boot([{ text: "a", ran: "qwen3-30b-a3b", usage: u(10, 2), models: [{ model: "qwen3-30b-a3b", ...u(10, 2) }] }], "local");
    await say();
    const row = (await j(await call("GET", "/api/usage?range=today"))).agents.find((a: any) => a.key === agent.id);
    expect(row.turns).toBe(1);
    expect(row).not.toHaveProperty("ranMismatch24h");
    expect((await j(await call("GET", "/api/audit?kind=turn.model_mismatch"))).entries).toEqual([]);
  });
  it("a turn that ran the set model records one row, no audit, and no modelMismatch on the overview", async () => {
    const { call, agent, say } = await boot([{ text: "a", ran: "claude-sonnet-4-5-20250929", usage: u(10, 2) }]);
    await say();
    const row = (await j(await call("GET", "/api/usage?range=today"))).agents.find((a: any) => a.key === agent.id);
    expect(row.models).toEqual([expect.objectContaining({ model: "sonnet", tokens: expect.objectContaining({ inputTokens: 10, outputTokens: 2 }), turns: 1 })]);
    expect(row).not.toHaveProperty("ranMismatch24h");
    expect((await j(await call("GET", "/api/audit?kind=turn.model_mismatch"))).entries).toEqual([]);
    const act = (await j(await call("GET", "/api/agents/activity?range=today"))).agents.find((a: any) => a.agentId === agent.id);
    expect(act).not.toHaveProperty("modelMismatch");
  });
});
