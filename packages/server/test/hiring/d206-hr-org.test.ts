// #206: HR places agents in the org chart (team, manager, responsibilities), on hire_agent and with set_agent_org, under the owner's
// D125 rules: the manager is another agent with no loop, HR never sets a person manager, and nothing it does lets a person manage
// more agents without the owner's confirm. Author: automapal-backend-dev.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import { openSqliteStore } from "../../src/adapters/sqlite-store.js";
import { createHiring } from "../../src/domain/hiring.js";
import type { AuditEvent, ToolContext } from "../../src/ports.js";

let dir = "", keyDir = "", srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of [dir, keyDir]) if (d) rmSync(d, { recursive: true, force: true }); dir = keyDir = ""; });

type S = { cookie: string; csrf: string };
type Org = { team: string; manager: string; managerPerson?: string; responsibilities: string };
async function boot() {
  dir = mkdtempSync(join(tmpdir(), "orcie-d206-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-d206k-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, hrProviderId: "fake", serverKeyPath: join(keyDir, "server.key") });
  const owner = await ownerSession(srv.url, dir, false);
  const token = readFileSync(join(dir, "service-token"), "utf8").trim();
  const call = (s: S, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const ctl = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const agent = async (name: string): Promise<string> => {
    const r = await call(owner, "POST", "/api/agents", { name, providerId: "fake" });
    expect(r.status).toBe(201);
    return ((await r.json()) as { id: string }).id;
  };
  const orgOf = async (id: string): Promise<Org> => (((await (await call(owner, "GET", "/api/agents")).json()) as { agents: Array<{ id: string; org: Org }> }).agents.find((a) => a.id === id)!).org;
  let n = 0;
  /** One HR turn on the owner's own message in HR's DM, calling these tools; their results in order. */
  const hr = async (tools: Array<{ name: string; args: unknown }>): Promise<Array<{ ok: boolean; text: string }>> => {
    await ctl("POST", "/api/test/script", { replies: [{ text: "done", tools }] });
    expect((await call(owner, "POST", "/api/conversations/dm-hr/messages", { text: "please do it", clientMessageId: `h${++n}` })).status).toBeLessThan(300);
    await srv!.idle();
    const turns = ((await (await ctl("GET", "/api/test/turns")).json()) as { turns: Array<{ toolResults: Array<{ ok: boolean; out: string }> }> }).turns;
    return turns.at(-1)!.toolResults.map((r) => ({ ok: r.ok, text: r.out }));
  };
  const person = async (email: string): Promise<string> => {
    await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "person", email }) });
    const id = ((await (await call(owner, "GET", "/api/people")).json()) as { people: Array<{ id: string; email: string }> }).people.find((p) => p.email === email)!.id;
    expect((await call(owner, "POST", `/api/people/${id}/approve`, { role: "member", canSend: true, rooms: [] })).status).toBe(200);
    return id;
  };
  /** The owner makes a person an agent's manager, through D125's confirm step. */
  const setPerson = async (agentId: string, personId: string) => {
    const first = await call(owner, "PATCH", `/api/agents/${agentId}`, { org: { managerPerson: personId } });
    expect(first.status).toBe(409);
    const ids = ((await first.json()) as { agents: Array<{ id: string }> }).agents.map((a) => a.id);
    expect((await call(owner, "PATCH", `/api/agents/${agentId}`, { org: { managerPerson: personId }, confirmAgents: ids })).status).toBe(200);
  };
  const audit = async (kind: string) => (((await (await call(owner, "GET", `/api/audit?kind=${kind}`)).json()) as { entries: Array<{ detail: string }> }).entries).map((e) => e.detail);
  return { owner, call, agent, orgOf, hr, person, setPerson, audit };
}

describe("#206 HR sets the org chart", () => {
  it("hire_agent takes team, manager (by name) and responsibilities, and the new agent shows under its lead", async () => {
    const { agent, orgOf, hr, audit } = await boot();
    const lead = await agent("Atlas");
    const [r] = await hr([{ name: "hire_agent", args: { name: "Nova", org: { team: "Platform", manager: "Atlas", responsibilities: "Builds the API" } } }]);
    expect(r!.ok).toBe(true);
    expect(r!.text).toContain("reports to Atlas");
    expect(await orgOf("nova")).toMatchObject({ team: "Platform", manager: lead, responsibilities: "Builds the API" });
    expect((await audit("agent.profile_changed")).some((d) => d.includes("org.manager") && d.includes("(by HR)"))).toBe(true);
  });

  it("set_agent_org moves an existing agent, back to the owner too; a loop, itself, an unknown agent and a person manager are refused", async () => {
    const { agent, orgOf, hr } = await boot();
    const a = await agent("Atlas"), b = await agent("Bo");
    const res = await hr([
      { name: "set_agent_org", args: { agent: "Bo", manager: "Atlas", team: "Core" } },
      { name: "set_agent_org", args: { agent: "Atlas", manager: "Bo" } }, // Bo already reports to Atlas: a loop
      { name: "set_agent_org", args: { agent: "Atlas", manager: "Atlas" } },
      { name: "set_agent_org", args: { agent: "Ghost", manager: "Atlas" } },
      { name: "set_agent_org", args: { agent: "Bo", managerPerson: "p_x" } },
    ]);
    const res2 = await hr([{ name: "hire_agent", args: { name: "Zed", org: { managerPerson: "p_x" } } }]); // at most 5 scripted tools a reply
    expect([...res, ...res2].map((r) => r.ok)).toEqual([true, false, false, false, false, false]);
    expect(res2[0]!.text).toContain("only the owner can make a person");
    expect(await orgOf(b)).toMatchObject({ manager: a, team: "Core" });
    expect(await orgOf(a)).toMatchObject({ manager: "" });
    const [back] = await hr([{ name: "set_agent_org", args: { agent: b, manager: "" } }]);
    expect(back!.ok).toBe(true);
    expect((await orgOf(b)).manager).toBe("");
    expect((await orgOf(b)).team).toBe("Core"); // only what was given changes
  });

  it("the owner can be named as the manager: by id, by their name, as \"the owner\" or \"none\"; an unknown name is still refused", async () => {
    const { owner, call, agent, orgOf, hr } = await boot();
    const a = await agent("Atlas"), b = await agent("Bo");
    const me = (await (await call(owner, "GET", "/api/people")).json()) as { people: Array<{ id: string; role: string; displayName: string }> };
    const o = me.people.find((p) => p.role === "owner")!;
    for (const who of [o.id, o.displayName, "The Owner", "none"]) {
      await hr([{ name: "set_agent_org", args: { agent: b, manager: "Atlas" } }]);
      expect((await orgOf(b)).manager).toBe(a);
      const [r] = await hr([{ name: "set_agent_org", args: { agent: b, manager: who } }]);
      expect({ who, ok: r!.ok, text: r!.text }).toMatchObject({ ok: true });
      expect((await orgOf(b)).manager).toBe("");
    }
    const [bad] = await hr([{ name: "set_agent_org", args: { agent: b, manager: "Nobody Atall" } }]);
    expect(bad!.ok).toBe(false);
    expect(bad!.text).toContain('for the owner, give "owner" or an empty manager');
    // An agent actually named "none" is a real manager, not the owner.
    const n = await agent("none");
    await hr([{ name: "set_agent_org", args: { agent: b, manager: "none" } }]);
    expect((await orgOf(b)).manager).toBe(n);
  });

  it("never lets a person manage more agents without the owner's confirm: the move and the hire's org are refused", async () => {
    const { agent, orgOf, hr, person, setPerson } = await boot();
    const mia = await person("mia@example.test");
    const a = await agent("Atlas"), d = await agent("Dee");
    await setPerson(a, mia); // Mia manages Atlas and everything below it
    const [move, hire] = await hr([
      { name: "set_agent_org", args: { agent: "Dee", manager: "Atlas" } },
      { name: "hire_agent", args: { name: "Nova", org: { manager: "Atlas" } } },
    ]);
    expect(move!.ok).toBe(false);
    expect(move!.text).toContain("the owner confirms that");
    expect((await orgOf(d)).manager).toBe("");
    // The hire goes ahead without its manager, and says so.
    expect(hire!.ok).toBe(true);
    expect(hire!.text).toContain("its org was not set");
    expect((await orgOf("nova")).manager).toBe("");
  });

  it("a move that only narrows what a person manages is allowed, clears the person manager and is audited", async () => {
    const { agent, orgOf, hr, person, setPerson, audit } = await boot();
    const mia = await person("mia@example.test");
    const a = await agent("Atlas"), d = await agent("Dee");
    await setPerson(a, mia);
    const [r] = await hr([{ name: "set_agent_org", args: { agent: "Atlas", manager: "Dee" } }]);
    expect(r!.ok).toBe(true);
    const after = await orgOf(a);
    expect(after.manager).toBe(d);
    expect(after.managerPerson ?? "").toBe("");
    expect((await audit("agent.manager_person")).some((x) => x === `${a} -> none`)).toBe(true);
    expect((await audit("grant.manager_derived")).some((x) => x.startsWith(`${mia} +[] -[`) && x.includes(a))).toBe(true);
  });
});

describe("#206 set_agent_org follows the hiring rule (D33, D145)", () => {
  it("from a room: refused with relaxed off, done with it on; HR only either way", async () => {
    const d = mkdtempSync(join(tmpdir(), "orcie-d206r-")), clock = { now: () => new Date("2026-12-18T12:00:00Z") };
    const store = openSqliteStore(d, clock, "w");
    try {
      const hrRow = store.ensureHr("fake"), ada = store.createAgent({ name: "Ada", providerId: "fake", model: "m" });
      const room = store.createRoom({ title: "Team", agentIds: [hrRow.id, ada.id] }); if (room === "no-agent") throw new Error("room");
      const sets: Array<[string, unknown]> = [], audit: AuditEvent[] = [];
      const hiring = createHiring({ store, providerIds: () => ["fake"], signedIn: async () => true, host: { cpus: 8, memoryMb: 16384 }, clock,
        audit: { record: (e) => { audit.push(e); }, recent: () => [], page: () => [] }, setOrg: (id, org) => { sets.push([id, org]); return undefined; } });
      const call = (c: Partial<ToolContext>) => Promise.resolve().then(() => hiring.call({ agentId: hrRow.id, conversationId: room.id, tainted: false, ...c }, "set_agent_org", { agent: "Ada", team: "Core" }));
      await expect(call({})).rejects.toThrow("only for a request in the owner's own message");
      expect(sets).toEqual([]);
      expect(await call({ relaxed: true })).toContain("Ada: team updated");
      expect(sets).toEqual([[ada.id, { team: "Core" }]]);
      expect(audit.some((e) => e.kind === "hr.org_set")).toBe(true);
      await expect(Promise.resolve().then(() => hiring.call({ agentId: ada.id, conversationId: ada.dmId, tainted: false, ownerOnly: true }, "set_agent_org", { agent: "Ada", team: "x" }))).rejects.toThrow("only the HR agent");
    } finally { store.close(); rmSync(d, { recursive: true, force: true }); }
  });
});
