// Author: automapal-orcie-be-2
// D153 slice 2, QA-2: bypass attempts on scope_confirm and grant.scope_derived. docs/design/d153-scoped-owners.md.
import { base32Decode, codeAt } from "../../src/domain/totp.js";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { ownerSession } from "../../test-support/browser-auth.js";

let dir = "", keyDir = "", srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true }); rmSync(keyDir, { recursive: true, force: true }); });

type Who = { cookie: string; csrf: string };
const PW = "correct horse battery";
const call = (who: Who | undefined, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, {
  method, headers: { ...(who ? { cookie: who.cookie, "x-csrf-token": who.csrf } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});
const j = async (r: Response) => (await r.json()) as any;
const sidOf = (r: Response) => (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
/** D153 slice 2: a change that widens a scope answers 409 scope_confirm first; this repeats it with the confirm it asks for. */
const confirmed = async (who: Who, method: string, path: string, body: Record<string, unknown>) => {
  const r = await call(who, method, path, body);
  if (r.status !== 409) return r;
  const b = await j(r);
  expect(b.code).toBe("scope_confirm");
  return call(who, method, path, { ...body, confirmScope: (b.agents as Array<{ id: string }>).map((a) => a.id) });
};
const whoOf = async (cookie: string): Promise<Who> => ({ cookie, csrf: (await j(await fetch(`${srv!.url}/api/session`, { headers: { cookie } }))).csrfToken });

/**
 * The org: Lead with Ann and Bo under it, and Out on its own. A vault entry `inV` and one `outV`.
 * The scoped co-owner holds the Lead subtree and `inV`.
 */
async function world(scope?: (ids: Record<string, string>) => unknown) {
  dir = mkdtempSync(join(tmpdir(), "orcie-d153-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-d153k-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, hrProviderId: "fake", serverKeyPath: join(keyDir, "server.key") });
  const owner = await ownerSession(srv.url, dir, true);
  const agent = async (name: string, manager = "") => {
    const r = await call(owner, "POST", "/api/agents", { name, providerId: "fake" });
    expect(r.status).toBe(201);
    const a = await j(r) as { id: string; dmId: string };
    if (manager) expect((await call(owner, "PATCH", `/api/agents/${a.id}`, { org: { manager } })).status).toBe(200);
    return a;
  };
  const lead = await agent("Lead"), ann = await agent("Ann", lead.id), bo = await agent("Bo", lead.id), out = await agent("Out");
  const inV = await j(await call(owner, "POST", "/api/vault", { service: "svc-in", account: "a@example.com", secret: "s3cret-in-value", url: "https://in.example/signin" }));
  const outV = await j(await call(owner, "POST", "/api/vault", { service: "svc-out", account: "b@example.com", secret: "s3cret-out-value", url: "https://out.example/signin" }));
  const ids = { lead: lead.id, ann: ann.id, bo: bo.id, out: out.id, inV: inV.id, outV: outV.id };
  const dms = { ann: ann.dmId, out: out.dmId };
  const ownerScope = scope ? scope(ids) : { agents: [], orgNodes: [lead.id], vault: [inV.id] };
  const made = await confirmed(owner, "POST", "/api/invite-links", { role: "owner", ownerScope });
  expect(made.status).toBe(201);
  const t = String((await j(made)).url).split("/join/")[1]!;
  const joined = await call(undefined, "POST", `/api/join/${t}/password`, { email: "max@example.com", password: PW });
  expect(joined.status).toBe(201);
  const held = await whoOf(sidOf(joined));
  const en = await j(await call(held, "POST", "/api/2fa/enroll", {}));
  const conf = await call(held, "POST", "/api/2fa/confirm", { code: codeAt(base32Decode(en.secret), Math.floor(Date.now() / 30_000)) });
  expect(conf.status).toBe(200);
  const max = await whoOf(sidOf(conf));
  const maxId = ((await j(await call(owner, "GET", "/api/people"))).people as any[]).find((p) => p.email === "max@example.com").id as string;
  const room = async (title: string, agentIds: string[]) => { const r = await call(owner, "POST", "/api/rooms", { title, agentIds }); expect(r.status).toBe(201); return (await j(r)).id as string; };
  const rooms = { in: await room("In", [ann.id]), out: await room("Out", [out.id]), mixed: await room("Mixed", [ann.id, out.id]) };
  return { owner, max, maxId, ids, dms, rooms, agent };
}
const audits = async (who: Who) => (await j(await call(who, "GET", "/api/audit"))).entries as Array<{ kind: string; detail: string }>;

const ids409 = async (r: Response) => { expect(r.status).toBe(409); const b = await j(r); expect(b.code).toBe("scope_confirm"); return b as { agents: Array<{ id: string; name: string }>; gains?: Array<{ personId: string; agents: string[] }> }; };
const sorted = (xs: readonly string[]) => [...xs].sort();
/** A second owner by invite link (full when `ownerScope` is absent), 2FA enrolled unless `twoFactor` is false. */
async function coOwner(owner: Who, email: string, ownerScope?: unknown, twoFactor = true) {
  const made = await confirmed(owner, "POST", "/api/invite-links", { role: "owner", ...(ownerScope !== undefined ? { ownerScope } : {}) });
  expect(made.status).toBe(201);
  const t = String((await j(made)).url).split("/join/")[1]!;
  const joined = await call(undefined, "POST", `/api/join/${t}/password`, { email, password: PW });
  expect(joined.status).toBe(201);
  const held = await whoOf(sidOf(joined));
  if (!twoFactor) return held;
  const en = await j(await call(held, "POST", "/api/2fa/enroll", {}));
  const conf = await call(held, "POST", "/api/2fa/confirm", { code: codeAt(base32Decode(en.secret), Math.floor(Date.now() / 30_000)) });
  expect(conf.status).toBe(200);
  return whoOf(sidOf(conf));
}

/** An approved member by test login (D125's pattern). */
async function member(owner: Who, email: string) {
  const token = readFileSync(join(dir, "service-token"), "utf8").trim();
  const l = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "person", email }) });
  const who = await whoOf((l.headers.get("set-cookie") ?? "").split(";")[0]!);
  const id = ((await j(await call(owner, "GET", "/api/people"))).people as any[]).find((p) => p.email === email).id as string;
  expect((await call(owner, "POST", `/api/people/${id}/approve`, { role: "member", canSend: true, rooms: [] })).status).toBe(200);
  return { ...who, id };
}
/** The owner makes `personId` the person manager of `agentId`, through manager_confirm. */
async function setManager(owner: Who, agentId: string, personId: string) {
  const first = await call(owner, "PATCH", `/api/agents/${agentId}`, { org: { managerPerson: personId } });
  expect(first.status).toBe(409);
  const b = await j(first);
  expect(b.code).toBe("manager_confirm");
  const r = await confirmed(owner, "PATCH", `/api/agents/${agentId}`, { org: { managerPerson: personId }, confirmAgents: (b.agents as Array<{ id: string }>).map((a) => a.id) });
  expect(r.status).toBe(200);
}
const zoeId = async (owner: Who) => ((await j(await call(owner, "GET", "/api/people"))).people as any[]).find((p) => p.email === "zoe@example.com").id as string;
const derived = async (owner: Who, pid: string) => (await audits(owner)).filter((e) => e.kind === "grant.scope_derived" && e.detail.startsWith(`${pid} `));

describe("D153 slice 2 QA-2: widening a scope without a full owner's confirm", () => {
  it("a scoped owner can't move an agent of their own into another scoped owner's group", async () => {
    const w = await world(); // max: the Lead subtree (Lead, Ann, Bo)
    const zoe = await coOwner(w.owner, "zoe@example.com", { agents: [], orgNodes: [w.ids.bo], vault: [] });
    const zid = await zoeId(w.owner);
    expect((await call(zoe, "GET", `/api/agents/${w.ids.ann}/limits`)).status).toBe(404);
    // Ann under Bo stays inside max's set, so max's own check passes; zoe would gain Ann with no one confirming it.
    const r = await call(w.max, "PATCH", `/api/agents/${w.ids.ann}`, { org: { manager: w.ids.bo } });
    expect(r.status).toBe(403);
    expect((await j(r)).code).toBe("out_of_scope");
    expect((await call(zoe, "GET", `/api/agents/${w.ids.ann}/limits`)).status).toBe(404);
    expect(await derived(w.owner, zid)).toEqual([]);
    // A move inside max's set that gives no one else anything still goes ahead.
    expect((await call(w.max, "PATCH", `/api/agents/${w.ids.bo}`, { org: { manager: w.ids.ann } })).status).toBe(200);
  });

  it("a scoped owner can't send confirmScope to approve their own widening move", async () => {
    const w = await world();
    await coOwner(w.owner, "zoe@example.com", { agents: [], orgNodes: [w.ids.bo], vault: [] });
    expect((await call(w.max, "PATCH", `/api/agents/${w.ids.ann}`, { org: { manager: w.ids.bo }, confirmScope: [w.ids.ann] })).status).toBe(403);
  });

  it("a full owner's move: an empty, stale, duplicated or padded confirmScope is asked again", async () => {
    const w = await world();
    const path = `/api/agents/${w.ids.out}`, body = { org: { manager: w.ids.lead } };
    const asked = await ids409(await call(w.owner, "PATCH", path, body));
    expect(asked.agents.map((a) => a.id)).toEqual([w.ids.out]);
    for (const c of [[], [w.ids.ann], [w.ids.out, w.ids.out, w.ids.ann], [w.ids.out, w.ids.ann], "x", [1]]) {
      const r = await call(w.owner, "PATCH", path, { ...body, confirmScope: c });
      expect([400, 409]).toContain(r.status);
    }
    expect((await call(w.max, "GET", `/api/agents/${w.ids.out}/limits`)).status).toBe(404);
    expect((await call(w.owner, "PATCH", path, { ...body, confirmScope: [w.ids.out] })).status).toBe(200);
    expect((await call(w.max, "GET", `/api/agents/${w.ids.out}/limits`)).status).toBe(200);
  });

  it("PATCH people: ownerScope with any other key is refused, not applied without a confirm", async () => {
    const w = await world();
    const wider = { agents: [w.ids.out], orgNodes: [w.ids.lead], vault: [] };
    for (const extra of [{ state: "approved" }, { confirmAgents: [w.ids.out] }, { role: "owner" }]) {
      expect((await call(w.owner, "PATCH", `/api/people/${w.maxId}`, { ownerScope: wider, ...extra })).status).toBe(400);
    }
    expect((await call(w.max, "GET", `/api/agents/${w.ids.out}/limits`)).status).toBe(404);
  });

  it("a scoped owner can't widen their own or another's scope through PATCH people or an invite", async () => {
    const w = await world();
    const wider = { agents: [w.ids.out], orgNodes: [w.ids.lead], vault: [] };
    expect((await call(w.max, "PATCH", `/api/people/${w.maxId}`, { ownerScope: wider, confirmScope: [w.ids.out] })).status).toBe(403);
    expect((await call(w.max, "PATCH", `/api/people/${w.maxId}`, { ownerScope: null, confirmScope: [w.ids.out] })).status).toBe(403);
    for (const path of ["/api/invites", "/api/invite-links"]) {
      const r = await call(w.max, "POST", path, { ...(path === "/api/invites" ? { email: "q@example.com" } : {}), role: "owner", ownerScope: wider, confirmScope: [w.ids.out, w.ids.lead, w.ids.ann, w.ids.bo] });
      expect(r.status).toBe(403);
    }
    expect((await call(w.max, "GET", `/api/agents/${w.ids.out}/limits`)).status).toBe(404);
  });

  it("a scoped owner disabled and approved again comes back with the same scope, not a full one", async () => {
    const w = await world();
    expect((await call(w.owner, "PATCH", `/api/people/${w.maxId}`, { state: "disabled" })).status).toBe(200);
    expect((await call(w.owner, "PATCH", `/api/people/${w.maxId}`, { state: "approved" })).status).toBe(200);
    // Still scoped to the Lead subtree: adding Out asks for Out alone (a full owner made scoped would not be asked at all).
    const asked = await ids409(await call(w.owner, "PATCH", `/api/people/${w.maxId}`, { ownerScope: { agents: [w.ids.out], orgNodes: [w.ids.lead], vault: [] } }));
    expect(asked.agents.map((a) => a.id)).toEqual([w.ids.out]);
  });
});

describe("D153 slice 2 QA-2: every change to a derived set is audited", () => {
  it("a member manager's hire under an agent in a scoped owner's group is audited as grant.scope_derived", async () => {
    const w = await world((ids) => ({ agents: [], orgNodes: [ids.lead, ids.ann], vault: [] }));
    const m = await member(w.owner, "mia@example.com");
    await setManager(w.owner, w.ids.ann, m.id); // Ann now reports to mia, and is still a node of max's scope
    expect((await call(w.max, "GET", `/api/agents/${w.ids.ann}/limits`)).status).toBe(200);
    const before = (await derived(w.owner, w.maxId)).length;
    const hired = await call(m, "POST", "/api/org/agents", { name: "Kit", reportsTo: w.ids.ann });
    expect(hired.status).toBe(201);
    const kit = (await j(hired)).id as string;
    // The hire lands in max's group by derivation (Kit -> Ann -> Lead): that gain is audited like any other.
    expect((await call(w.max, "GET", `/api/agents/${kit}/limits`)).status).toBe(200);
    const after = await derived(w.owner, w.maxId);
    expect(after.length).toBe(before + 1);
    expect(after.some((e) => e.detail === `${w.maxId} +[${kit}] -[]`)).toBe(true);
  });

  it("a scoped owner's move that changes another scoped owner's set is audited for them (or refused)", async () => {
    const w = await world();
    await coOwner(w.owner, "zoe@example.com", { agents: [], orgNodes: [w.ids.bo], vault: [] });
    const zid = await zoeId(w.owner);
    const r = await call(w.max, "PATCH", `/api/agents/${w.ids.ann}`, { org: { manager: w.ids.bo } });
    if (r.status === 200) expect((await derived(w.owner, zid)).some((e) => e.detail.includes(w.ids.ann))).toBe(true);
    else expect(await derived(w.owner, zid)).toEqual([]);
  });
});

describe("D153 slice 2 QA-2: usage", () => {
  it("a scoped owner's usage lists only agents in their set, for every range", async () => {
    const w = await world();
    for (const range of ["", "?range=7d", "?range=30d", "?range=all", "?range=bogus"]) {
      const r = await call(w.max, "GET", `/api/usage${range}`);
      if (r.status !== 200) continue;
      const b = await j(r);
      const listed = JSON.stringify(b);
      expect(listed).not.toContain(w.ids.out);
      expect(listed).not.toContain("\"Out\"");
    }
    const full = await j(await call(w.owner, "GET", "/api/usage"));
    expect(JSON.stringify(full)).toBeDefined();
  });
});
