// [automapal-orcie-fe-4] #393 acceptance audit, the server half: GET /api/agents/activity gives the Work done counts "for the same
// range" as the usage, and "PRs opened" links to the code host. A criterion that is met is a plain `it`; a gap is an `it.fails` that
// says why. The page half is apps/web/test/agents/d393-audit.test.tsx.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqliteControl } from "../../src/adapters/sqlite-control.js";
import { ownerSession } from "../../test-support/browser-auth.js";

let dir: string; let srv: RunningServer;
const j = (r: Response) => r.json() as Promise<any>;
const day = (back = 0) => new Date(Date.now() - back * 86_400_000).toISOString().slice(0, 10);
beforeEach(async () => { dir = mkdtempSync(join(tmpdir(), "orcie-d393-")); srv = await startServer({ port: 0, dataDir: dir, testLogin: true }); });
afterEach(async () => { await srv.stop(); rmSync(dir, { recursive: true, force: true }); });
const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();

async function rig() {
  const s = await ownerSession(srv.url, dir, true);
  const call = (method: string, path: string, body?: unknown) => fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const hire = async (name: string) => (await j(await call("POST", "/api/agents", { name, providerId: "fake" }))) as { id: string; dmId: string };
  let n = 0;
  const say = async (a: { dmId: string }, reply: string) => {
    expect((await fetch(`${srv.url}/api/test/script`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify({ replies: [reply] }) })).status).toBeLessThan(300);
    expect((await call("POST", `/api/conversations/${a.dmId}/messages`, { text: "go", clientMessageId: `d${++n}` })).status).toBeLessThan(300);
    await srv.idle();
  };
  const row = async (id: string, range: string) => ((await j(await call("GET", `/api/agents/activity?range=${range}`))).agents as any[]).find((r) => r.agentId === id);
  const actions = (agentId: string, back: number, k: number) => { const c = openSqliteControl(dir, "default"); c.addUsage(agentId, day(back), 0, k); c.close(); };
  const link = async (prefix: string) => {
    const c = await call("POST", "/api/vault", { kind: "code_host", service: "gh", host: "github.com", secret: "github_pat_CanaryCodeHostToken_0123456789" });
    expect(c.status).toBe(201);
    expect((await call("PUT", `/api/vault/${(await j(c)).id}/grants`, { agentIds: [], grantPrefixes: [prefix], excludePrefixes: [] })).status).toBe(200);
  };
  return { hire, say, row, actions, link };
}

describe("#393 acceptance audit, server [automapal-orcie-fe-4]", () => {
  it("3. the counts follow the range asked for: today, 7d and 30d each count only their own days", async () => {
    const r = await rig();
    const a = await r.hire("Ada");
    r.actions(a.id, 0, 1); r.actions(a.id, 3, 10); r.actions(a.id, 20, 100);
    expect((await r.row(a.id, "today")).actions).toBe(1);
    expect((await r.row(a.id, "7d")).actions).toBe(11);
    expect((await r.row(a.id, "30d")).actions).toBe(111);
  });

  it("3. PRs opened need a code-host link: null without one, a count with one", async () => {
    const r = await rig();
    const a = await r.hire("Coder-1");
    await r.say(a, "opened https://github.com/acme/app/pull/1");
    expect((await r.row(a.id, "today")).prsLinked).toBeNull();
    await r.link("Coder-");
    expect((await r.row(a.id, "today")).prsLinked).toBe(1);
  });

  // Gap: the issue counts PRs *opened*, but the server counts every pull-request URL in the agent's posts and task evidence
  // (server.ts, the `/pull/` scan), so a PR the agent only reviewed (or quoted) counts as one it opened.
  it.fails("3. a PR another agent opened and this one only reviewed is not counted as opened by the reviewer", async () => {
    const r = await rig();
    await r.link("Coder-");
    const author = await r.hire("Coder-1"), reviewer = await r.hire("Coder-2");
    await r.say(author, "opened https://github.com/acme/app/pull/1");
    await r.say(reviewer, "approved https://github.com/acme/app/pull/1");
    expect((await r.row(author.id, "today")).prsLinked).toBe(1);
    expect((await r.row(reviewer.id, "today")).prsLinked).toBe(0);
  });
});
