// #206 audit (Q74): HR places agents in the org chart. One test per want of the issue, plus its "also check". A want that holds is
// a plain `it`; a gap would be an `it.fails` naming it. The server runs for real with the fake HR provider, so hire_agent,
// propose_plan and set_agent_org are the shipped tools behind the router's owner-only rule; the relaxed rule (D145) is checked on
// createHiring as the router calls it. The web plan is checked in its source and its own tests (apps/web/test/app). The Mac
// hook run for packages/agent is recorded on main (e517e69c), not rerun here. Author: [automapal-orcie-be-4]
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { HirePlanView } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import { openSqliteStore } from "../../src/adapters/sqlite-store.js";
import { createHiring } from "../../src/domain/hiring.js";
import { TOOLS } from "../../../agent/src/tools.js";
import type { ToolContext } from "../../src/ports.js";

const repo = resolve(import.meta.dirname, "../../../..");
const read = (p: string) => readFileSync(join(repo, p), "utf8");
let dir = "", keyDir = "", srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of [dir, keyDir]) if (d) rmSync(d, { recursive: true, force: true }); dir = keyDir = ""; });

type Org = { team: string; manager: string; managerPerson?: string; responsibilities: string };
async function boot() {
  dir = mkdtempSync(join(tmpdir(), "d206a-")); keyDir = mkdtempSync(join(tmpdir(), "d206ak-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, hrProviderId: "fake", serverKeyPath: join(keyDir, "server.key") });
  const owner = await ownerSession(srv.url, dir, false);
  const token = readFileSync(join(dir, "service-token"), "utf8").trim();
  const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie: owner.cookie, "x-csrf-token": owner.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const ctl = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const agent = async (name: string) => ((await (await call("POST", "/api/agents", { name, providerId: "fake" })).json()) as { id: string }).id;
  const orgOf = async (id: string): Promise<Org> => (((await (await call("GET", "/api/agents")).json()) as { agents: Array<{ id: string; org: Org }> }).agents.find((a) => a.id === id)!).org;
  let n = 0;
  /** One HR turn on the owner's own message in HR's DM, calling these tools; their results in order. */
  const hr = async (tools: Array<{ name: string; args: unknown }>) => {
    await ctl("POST", "/api/test/script", { replies: [{ text: "done", tools }] });
    expect((await call("POST", "/api/conversations/dm-hr/messages", { text: "please do it", clientMessageId: `a${++n}` })).status).toBeLessThan(300);
    await srv!.idle();
    const turns = ((await (await ctl("GET", "/api/test/turns")).json()) as { turns: Array<{ toolResults: Array<{ ok: boolean; out: string }> }> }).turns;
    return turns.at(-1)!.toolResults.map((r) => ({ ok: r.ok, text: r.out }));
  };
  const person = async (email: string) => {
    await ctl("POST", "/api/test/login", { as: "person", email });
    const id = ((await (await call("GET", "/api/people")).json()) as { people: Array<{ id: string; email: string }> }).people.find((p) => p.email === email)!.id;
    expect((await call("POST", `/api/people/${id}/approve`, { role: "member", canSend: true, rooms: [] })).status).toBe(200);
    return id;
  };
  return { call, agent, orgOf, hr, person };
}

describe("#206 audit: HR sets team, manager and responsibilities", () => {
  it("1a: hire_agent takes org {team, manager (an agent's id or name), responsibilities}, offered in its tool schema", async () => {
    const hire = TOOLS.find((t) => t.name === "hire_agent")!.inputSchema as { properties: Record<string, { properties?: Record<string, unknown> }> };
    expect(Object.keys(hire.properties["org"]!.properties!)).toEqual(["team", "manager", "responsibilities"]);
    const { agent, orgOf, hr } = await boot();
    const lead = await agent("Atlas");
    const [byId, byName] = await hr([
      { name: "hire_agent", args: { name: "Nova", org: { team: "Platform", manager: lead, responsibilities: "Builds the API" } } },
      { name: "hire_agent", args: { name: "Orla", org: { manager: " ATLAS " } } },
    ]);
    expect([byId!.ok, byName!.ok]).toEqual([true, true]);
    expect(byId!.text).toContain("reports to Atlas");
    expect(await orgOf("nova")).toMatchObject({ team: "Platform", manager: lead, responsibilities: "Builds the API" });
    expect((await orgOf("orla")).manager).toBe(lead);
  });

  it("1b: propose_plan takes team and who it reports to; the owner reads them in the plan, and the plan form fills and edits them", async () => {
    const { call, agent, hr } = await boot();
    await agent("Atlas");
    const [r] = await hr([{ name: "propose_plan", args: { name: "Nova", team: "Platform", reportsTo: "Atlas", purpose: "Builds the API" } }]);
    expect(r!.ok).toBe(true);
    const plans = ((await (await call("GET", "/api/agents")).json()) as { agents: Array<{ role?: string; dmId: string }> }).agents;
    const dm = plans.find((a) => a.role === "hr")!.dmId;
    const view = (await (await call("GET", `/api/conversations/${dm}/hire-plan`)).json()) as HirePlanView;
    expect(view.plan).toMatchObject({ name: "Nova", team: "Platform", reportsTo: "Atlas", purpose: "Builds the API" });
    // The plan window: HR's team and "reports to" (when it names an agent here) fill editable fields, sent back to HR as lines.
    const form = read("apps/web/src/HireForm.tsx");
    expect(form).toContain("agents.find((a) => a.name.toLowerCase() === p.reportsTo!.trim().toLowerCase())?.name");
    expect(form).toContain('...(p.team !== undefined ? { team: p.team } : {})');
    expect(form).toMatch(/data-testid="hire-team" value=\{d\.team\}[^\n]*onChange=/);
    expect(form).toMatch(/data-testid="hire-manager" value=\{d\.managerName\} onChange=/);
    expect(form).toContain('line("Reports to", d.managerName)');
    expect(read("apps/web/test/app/app.test.tsx")).toContain('expect(screen.getByTestId("hire-team")).toHaveValue("Docs team")');
  });

  it("1c: managerPerson: HR can't set a person manager (refused in hire_agent, set_agent_org and the plan); the owner does, with D125's confirm", async () => {
    const { agent, orgOf, hr } = await boot();
    const a = await agent("Atlas");
    const res = await hr([
      { name: "hire_agent", args: { name: "Nova", org: { managerPerson: "p_x" } } },
      { name: "set_agent_org", args: { agent: "Atlas", managerPerson: "p_x" } },
      { name: "propose_plan", args: { name: "Nova", managerPerson: "p_x" } },
    ]);
    expect(res.map((r) => r.ok)).toEqual([false, false, false]);
    expect(res[0]!.text).toContain("only the owner can make a person an agent's manager");
    expect(res[1]!.text).toContain("only the owner can make a person an agent's manager");
    expect(res[2]!.text).toContain("unknown field managerPerson");
    expect((await orgOf(a)).managerPerson ?? "").toBe("");
  });

  it("2: set_agent_org changes an existing agent's manager or team; a move that widens a person's reach waits for the owner's confirm", async () => {
    const { call, agent, orgOf, hr, person } = await boot();
    const mia = await person("mia@example.test");
    const a = await agent("Atlas"), b = await agent("Bo"), c = await agent("Cy");
    const [move] = await hr([{ name: "set_agent_org", args: { agent: "Bo", manager: "Atlas", team: "Core" } }]);
    expect(move!.ok).toBe(true);
    expect(await orgOf(b)).toMatchObject({ manager: a, team: "Core" });
    // D125: the owner makes Mia Atlas's manager (with its confirm); HR moving Cy under Atlas would widen what Mia manages.
    const first = await call("PATCH", `/api/agents/${a}`, { org: { managerPerson: mia } });
    expect(first.status).toBe(409);
    const ids = ((await first.json()) as { agents: Array<{ id: string }> }).agents.map((x) => x.id);
    expect((await call("PATCH", `/api/agents/${a}`, { org: { managerPerson: mia }, confirmAgents: ids })).status).toBe(200);
    const [widen] = await hr([{ name: "set_agent_org", args: { agent: "Cy", manager: "Atlas" } }]);
    expect(widen!.ok).toBe(false);
    expect(widen!.text).toContain("the owner confirms that");
    expect((await orgOf(c)).manager).toBe("");
  });

  it("2 (the rule): set_agent_org, like hire_agent, needs the owner's own message in HR's DM (relaxed off)", async () => {
    const d = mkdtempSync(join(tmpdir(), "d206ar-")), clock = { now: () => new Date("2027-01-01T12:00:00Z") };
    const store = openSqliteStore(d, clock, "w");
    try {
      const hrRow = store.ensureHr("fake"); store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
      const sets: unknown[] = [];
      const hiring = createHiring({ store, providerIds: () => ["fake"], signedIn: async () => true, host: { cpus: 8, memoryMb: 16384 }, clock,
        audit: { record: () => {}, recent: () => [], page: () => [] }, setOrg: (id, org) => { sets.push([id, org]); return undefined; } });
      const call = (c: Partial<ToolContext>) => Promise.resolve().then(() => hiring.call({ agentId: hrRow.id, conversationId: hrRow.dmId, tainted: false, ...c }, "set_agent_org", { agent: "Ada", team: "Core" }));
      // Someone other than the owner writing in HR's DM is not the owner's request.
      await expect(call({ ownerOnly: false })).rejects.toThrow("only for a request in the owner's own message");
      expect(sets).toEqual([]);
      expect(await call({ ownerOnly: true })).toContain("Ada: team updated");
    } finally { store.close(); rmSync(d, { recursive: true, force: true }); }
  });

  it("also check: relaxed mode (D145) lets another agent's request through to hire_agent; with it off that is refused", async () => {
    const d = mkdtempSync(join(tmpdir(), "d206ax-")), clock = { now: () => new Date("2027-01-01T12:00:00Z") };
    const store = openSqliteStore(d, clock, "w");
    try {
      const hrRow = store.ensureHr("fake"), lead = store.createAgent({ name: "Lead", providerId: "fake", model: "m" });
      const room = store.createRoom({ title: "Team", agentIds: [hrRow.id, lead.id] }); if (room === "no-agent") throw new Error("room");
      const hiring = createHiring({ store, providerIds: () => ["fake"], signedIn: async () => true, host: { cpus: 8, memoryMb: 16384 }, clock,
        audit: { record: () => {}, recent: () => [], page: () => [] }, setOrg: () => undefined });
      const hire = (c: Partial<ToolContext>, name: string) => Promise.resolve().then(() => hiring.call({ agentId: hrRow.id, conversationId: room.id, tainted: false, ...c }, "hire_agent", { name }));
      await expect(hire({}, "Nova")).rejects.toThrow("only for a request in the owner's own message in HR's direct message");
      expect(store.agents().some((a) => a.name === "Nova")).toBe(false);
      expect(await hire({ relaxed: true }, "Nova")).toContain("hired Nova");
      // Intended: D145 is the owner's "all these relaxed", and the code says so where the rule is.
      expect(read("packages/server/src/domain/hiring.ts")).toContain("D145 (owner): in relaxed mode HR hires and makes rooms on a request from any conversation");
    } finally { store.close(); rmSync(d, { recursive: true, force: true }); }
  });
});
