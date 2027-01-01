// #393: GET /api/agents/activity, one test per count (messages, turns, actions, tasks finished, PRs linked), plus the range, the
// retired agent, owners only and the bad range. Seeds the stores beside the running server; messages and turns come from real fake-provider
// turns. Author: automapal-orcie-be.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqliteControl } from "../../src/adapters/sqlite-control.js";
import { openSqliteTasks } from "../../src/adapters/sqlite-tasks.js";
import { ownerSession } from "../../test-support/browser-auth.js";

let dir: string; let srv: RunningServer;
const j = (r: Response) => r.json() as Promise<any>;
const day = (back = 0) => new Date(Date.now() - back * 86_400_000).toISOString().slice(0, 10);
beforeEach(async () => { dir = mkdtempSync(join(tmpdir(), "orcie-act-")); srv = await startServer({ port: 0, dataDir: dir, testLogin: true }); });
afterEach(async () => { await srv.stop(); rmSync(dir, { recursive: true, force: true }); });
const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();

async function rig() {
  const s = await ownerSession(srv.url, dir, true);
  const call = (method: string, path: string, body?: unknown) => fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const hire = async (name: string) => (await j(await call("POST", "/api/agents", { name, providerId: "fake" }))) as { id: string; dmId: string };
  let n = 0;
  const say = async (a: { dmId: string }, text: string, script?: unknown[]) => {
    if (script) expect((await fetch(`${srv.url}/api/test/script`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify({ replies: script }) })).status).toBeLessThan(300);
    expect((await call("POST", `/api/conversations/${a.dmId}/messages`, { text, clientMessageId: `a${++n}` })).status).toBeLessThan(300);
    await srv.idle();
  };
  const activity = async (range = "today") => (await j(await call("GET", `/api/agents/activity?range=${range}`))).agents as any[];
  const row = async (id: string, range = "today") => (await activity(range)).find((r) => r.agentId === id);
  const done = (agentId: string, evidence = "", result = "ok") => {
    const t = openSqliteTasks(dir, "default");
    const added = t.add({ agentId, source: "user", title: "t", text: "t", dueAt: new Date(0), held: false }, new Date());
    if (added === "limit") throw new Error("limit");
    t.take(agentId, new Date()); t.finish(agentId, added.id, { ok: true, result, evidence }, new Date()); t.close();
  };
  const actions = (agentId: string, back: number, n: number) => { const c = openSqliteControl(dir, "default"); c.addUsage(agentId, day(back), 0, n); c.close(); };
  const link = async (prefix: string) => {
    const c = await call("POST", "/api/vault", { kind: "code_host", service: "gh", host: "github.com", secret: "github_pat_CanaryCodeHostToken_0123456789" });
    expect(c.status).toBe(201);
    expect((await call("PUT", `/api/vault/${(await j(c)).id}/grants`, { agentIds: [], grantPrefixes: [prefix], excludePrefixes: [] })).status).toBe(200);
  };
  return { call, hire, say, activity, row, done, actions, link };
}

describe("#393 GET /api/agents/activity", () => {
  it("messages: the agent's own posts, not the owner's; none for an agent that posted nothing", async () => {
    const r = await rig();
    const a = await r.hire("Ada"); await r.hire("Idle");
    await r.say(a, "one"); await r.say(a, "two");
    const row = await r.row(a.id);
    expect(row).toMatchObject({ name: "Ada", retired: false, messages: 2 });
    expect((await r.activity()).some((x) => x.name === "Idle")).toBe(false);
  });

  it("turns: one per turn the agent ran, read from the usage counter", async () => {
    const r = await rig();
    const a = await r.hire("Ada"), b = await r.hire("Bo");
    await r.say(a, "x"); await r.say(a, "y"); await r.say(b, "z");
    expect((await r.row(a.id)).turns).toBe(2);
    expect((await r.row(b.id)).turns).toBe(1);
  });

  it("#407 NO_REPLY rate: replies that ended in NO_REPLY over turns run", async () => {
    const r = await rig();
    const a = await r.hire("Ada"), b = await r.hire("Bo");
    await r.say(a, "x", ["hello"]); await r.say(a, "y", ["NO_REPLY"]);
    const ra = await r.row(a.id);
    expect(ra.replyTurns).toBe(2); expect(ra.noReplyTurns).toBe(1); expect(ra.noReplyRate).toBe(0.5);
    expect(ra.agentOnlyRuns).toBe(0);
  });
  it("actions: tool calls charged per day, summed over the range; yesterday's are not in today", async () => {
    const r = await rig();
    const a = await r.hire("Ada");
    r.actions(a.id, 0, 3); r.actions(a.id, 2, 5); r.actions(a.id, 40, 100);
    expect((await r.row(a.id, "today")).actions).toBe(3);
    expect((await r.row(a.id, "7d")).actions).toBe(8);
    expect((await r.row(a.id, "30d")).actions).toBe(8);
  });

  it("tasks finished: only tasks that ended done count; a failed or still-queued one does not", async () => {
    const r = await rig();
    const a = await r.hire("Ada");
    r.done(a.id); r.done(a.id);
    const t = openSqliteTasks(dir, "default");
    t.add({ agentId: a.id, source: "user", title: "q", text: "q", dueAt: new Date(Date.now() + 1e9), held: false }, new Date()); t.close();
    expect((await r.row(a.id)).tasksDone).toBe(2);
  });

  it("PRs linked: null without a code-host link; with one, distinct pull-request links in its posts and task evidence", async () => {
    const r = await rig();
    const a = await r.hire("Coder-1"), b = await r.hire("Plain");
    const pr = (n: number) => `https://github.com/acme/app/pull/${n}`;
    await r.say(b, "x", [`I opened ${pr(1)}`]);
    expect((await r.row(b.id)).prsLinked).toBeNull();
    await r.link("Coder-");
    expect((await r.row(b.id)).prsLinked).toBeNull(); // the grant is by name
    await r.say(a, "x", [`opened ${pr(7)} and ${pr(8)}, and again ${pr(7)}`]);
    r.done(a.id, `evidence ${pr(8)} ${pr(9)}`, `see ${pr(10)}`);
    expect((await r.row(a.id)).prsLinked).toBe(4); // 7, 8, 9, 10
    await r.say(a, "y", ["https://github.com/acme/app/issues/3 is not a PR"]);
    expect((await r.row(a.id)).prsLinked).toBe(4);
  });

  // Q119 #393 gap 3 [automapal-orcie-fe-3]
  it("PRs opened: each PR counts once, for the agent that said it opened it, else the first to post it; reviewers and quoters get none", async () => {
    const r = await rig();
    await r.link("Coder-");
    const a = await r.hire("Coder-1"), b = await r.hire("Coder-2"), c = await r.hire("Coder-3");
    const pr = (n: number) => `https://github.com/acme/app/pull/${n}`;
    await r.say(a, "x", [`looking at ${pr(1)}`]); // first to post it, but says nothing about opening it
    await r.say(b, "x", [`I opened ${pr(1)}\nand reviewed ${pr(2)}`]); // the claim wins over the earlier mention; only pr 1's line claims
    await r.say(c, "x", [`opened ${pr(2)}`]); // pr 2: b posted it first, c says it opened it
    r.done(a.id, `reviewed ${pr(2)}`); // task evidence of a PR someone else opened is not a PR opened
    r.done(c.id, `shipped ${pr(3)}`); // a PR nobody posted counts for the task's agent
    expect((await r.row(a.id)).prsLinked).toBe(0);
    expect((await r.row(b.id)).prsLinked).toBe(1);
    expect((await r.row(c.id)).prsLinked).toBe(2);
  });

  it("a linked agent with nothing linked is 0, not null", async () => {
    const r = await rig();
    await r.link("Coder-");
    const a = await r.hire("Coder-2");
    await r.say(a, "hi");
    expect((await r.row(a.id)).prsLinked).toBe(0);
  });

  it("a laid-off agent still active in the range is listed as retired; most active first", async () => {
    const r = await rig();
    const a = await r.hire("Ada"), b = await r.hire("Bo");
    await r.say(a, "x"); await r.say(b, "x"); await r.say(b, "y");
    expect((await r.call("POST", `/api/agents/${a.id}/layoff`, { confirm: "Ada" })).status).toBeLessThan(300);
    const rows = await r.activity();
    expect(rows.find((x) => x.agentId === a.id)).toMatchObject({ retired: true, name: "Ada" });
    expect(rows.map((x) => x.name).indexOf("Bo")).toBeLessThan(rows.map((x) => x.name).indexOf("Ada"));
  });

  it("the range: from is the first UTC day counted; a bad range is 400; the default is today", async () => {
    const r = await rig();
    for (const [range, back] of [["today", 0], ["7d", 6], ["30d", 29]] as const) {
      const v = await j(await r.call("GET", `/api/agents/activity?range=${range}`));
      expect(v).toMatchObject({ range, from: day(back) });
    }
    expect((await r.call("GET", "/api/agents/activity?range=year")).status).toBe(400);
    expect((await j(await r.call("GET", "/api/agents/activity"))).range).toBe("today");
    expect((await fetch(`${srv.url}/api/agents/activity`)).status).toBeGreaterThanOrEqual(401);
  });
});
