// D153 slice 2: scope_confirm before a change widens a scoped owner's reach, the grant.scope_derived audit, scoped usage, and
// decisions 3 (2FA first) and 4 (first owner only). docs/design/d153-scoped-owners.md. [automapal-orcie-be]
import { base32Decode, codeAt } from "../../src/domain/totp.js";
import { mkdtempSync, rmSync } from "node:fs";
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

describe("D153 slice 2: scope_confirm", () => {
  it("an invite and an invite link with a scope ask first; the exact list in any order goes ahead, a stale one is asked again", async () => {
    const w = await world();
    const scope = { agents: [w.ids.out], orgNodes: [w.ids.lead], vault: [] };
    for (const path of ["/api/invites", "/api/invite-links"]) {
      const body = { ...(path === "/api/invites" ? { email: "zed@example.com" } : {}), role: "owner", ownerScope: scope };
      const asked = await ids409(await call(w.owner, "POST", path, body));
      expect(sorted(asked.agents.map((a) => a.id))).toEqual(sorted([w.ids.out, w.ids.lead, w.ids.ann, w.ids.bo]));
      expect(asked.agents.find((a) => a.id === w.ids.ann)?.name).toBe("Ann");
      await ids409(await call(w.owner, "POST", path, { ...body, confirmScope: [w.ids.out, w.ids.lead] }));
      expect((await call(w.owner, "POST", path, { ...body, confirmScope: [w.ids.bo, w.ids.out, w.ids.ann, w.ids.lead] })).status).toBe(201);
    }
    // A full-owner invite is D115's rule, unchanged: not asked.
    expect((await call(w.owner, "POST", "/api/invite-links", { role: "owner" })).status).toBe(201);
  });

  it("PUT invite: widening asks; narrowing, a full-owner invite made scoped and a non-scope edit don't", async () => {
    const w = await world();
    const made = await confirmed(w.owner, "POST", "/api/invites", { email: "zoe@example.com", role: "owner", ownerScope: { agents: [w.ids.ann], orgNodes: [], vault: [] } });
    const iid = (await j(made)).id as string;
    const asked = await ids409(await call(w.owner, "PUT", `/api/invites/${iid}`, { role: "owner", ownerScope: { agents: [w.ids.ann, w.ids.out], orgNodes: [], vault: [] } }));
    expect(asked.agents.map((a) => a.id)).toEqual([w.ids.out]);
    expect((await call(w.owner, "PUT", `/api/invites/${iid}`, { role: "owner", ownerScope: { agents: [w.ids.ann, w.ids.out], orgNodes: [], vault: [] }, confirmScope: [w.ids.out] })).status).toBe(200);
    expect((await call(w.owner, "PUT", `/api/invites/${iid}`, { role: "owner", ownerScope: { agents: [w.ids.out], orgNodes: [], vault: [] } })).status).toBe(200);
    expect((await call(w.owner, "PUT", `/api/invites/${iid}`, { role: "owner" })).status).toBe(200);
    const full = await call(w.owner, "POST", "/api/invites", { email: "ivy@example.com", role: "owner" });
    expect(full.status).toBe(201);
    expect((await call(w.owner, "PUT", `/api/invites/${(await j(full)).id}`, { role: "owner", ownerScope: { agents: [w.ids.ann], orgNodes: [], vault: [] } })).status).toBe(200);
  });

  it("PATCH people: widening asks with gains for that person and is audited; narrowing and full to scoped are not asked", async () => {
    const w = await world();
    const wider = { agents: [w.ids.out], orgNodes: [w.ids.lead], vault: [] };
    const asked = await ids409(await call(w.owner, "PATCH", `/api/people/${w.maxId}`, { ownerScope: wider }));
    expect(asked.agents.map((a) => a.id)).toEqual([w.ids.out]);
    expect(asked.gains).toEqual([{ personId: w.maxId, agents: [w.ids.out] }]);
    expect((await call(w.max, "GET", `/api/agents/${w.ids.out}/limits`)).status).toBe(404); // nothing changed yet
    await ids409(await call(w.owner, "PATCH", `/api/people/${w.maxId}`, { ownerScope: wider, confirmScope: [] }));
    expect((await call(w.owner, "PATCH", `/api/people/${w.maxId}`, { ownerScope: wider, confirmScope: [w.ids.out] })).status).toBe(200);
    expect((await call(w.max, "GET", `/api/agents/${w.ids.out}/limits`)).status).toBe(200);
    expect((await audits(w.owner)).some((e) => e.kind === "grant.scope_derived" && e.detail === `${w.maxId} +[${w.ids.out}] -[]`)).toBe(true);
    expect((await call(w.owner, "PATCH", `/api/people/${w.maxId}`, { ownerScope: { agents: [w.ids.ann], orgNodes: [], vault: [] } })).status).toBe(200);
    const lost = (await audits(w.owner)).find((e) => e.kind === "grant.scope_derived" && e.detail.startsWith(`${w.maxId} +[] -[`));
    expect(lost?.detail).toContain(w.ids.out);
    expect(lost?.detail).not.toContain(w.ids.ann);
    // Scoped to full gains every agent a scope can hold: asked. Full back to scoped only narrows.
    const all = await ids409(await call(w.owner, "PATCH", `/api/people/${w.maxId}`, { ownerScope: null }));
    expect(all.agents.map((a) => a.id)).toEqual(expect.arrayContaining([w.ids.lead, w.ids.bo, w.ids.out]));
    expect(all.agents.map((a) => a.id)).not.toContain(w.ids.ann);
    expect((await call(w.owner, "PATCH", `/api/people/${w.maxId}`, { ownerScope: null, confirmScope: all.agents.map((a) => a.id) })).status).toBe(200);
    expect((await call(w.owner, "PATCH", `/api/people/${w.maxId}`, { ownerScope: { agents: [w.ids.ann], orgNodes: [], vault: [] } })).status).toBe(200);
  });

  it("a full owner's org move into a scoped owner's group asks, carries gains, and is audited as scope_derived", async () => {
    const w = await world();
    const asked = await ids409(await call(w.owner, "PATCH", `/api/agents/${w.ids.out}`, { org: { manager: w.ids.ann } }));
    expect(asked.agents).toEqual([{ id: w.ids.out, name: "Out" }]);
    expect(asked.gains).toEqual([{ personId: w.maxId, agents: [w.ids.out] }]);
    await ids409(await call(w.owner, "PATCH", `/api/agents/${w.ids.out}`, { org: { manager: w.ids.ann }, confirmScope: [w.ids.ann] }));
    expect((await call(w.owner, "PATCH", `/api/agents/${w.ids.out}`, { org: { manager: w.ids.ann }, confirmScope: [w.ids.out] })).status).toBe(200);
    expect((await audits(w.owner)).some((e) => e.kind === "grant.scope_derived" && e.detail === `${w.maxId} +[${w.ids.out}] -[]`)).toBe(true);
    // Moving it back out only narrows: not asked, and audited as lost.
    expect((await call(w.owner, "PATCH", `/api/agents/${w.ids.out}`, { org: { manager: "" } })).status).toBe(200);
    expect((await audits(w.owner)).some((e) => e.kind === "grant.scope_derived" && e.detail === `${w.maxId} +[] -[${w.ids.out}]`)).toBe(true);
    // A move that changes nobody's scope is not asked; confirmScope without an org change is a 400; a scoped owner can't send it.
    expect((await call(w.owner, "PATCH", `/api/agents/${w.ids.bo}`, { org: { manager: w.ids.lead } })).status).toBe(200);
    expect((await call(w.owner, "PATCH", `/api/agents/${w.ids.out}`, { confirmScope: [w.ids.out] })).status).toBe(400);
    expect((await j(await call(w.max, "PATCH", `/api/agents/${w.ids.bo}`, { org: { manager: w.ids.ann }, confirmScope: [] }))).code).toBe("full_owner_only");
  });
});

describe("D153 slice 2: scoped usage", () => {
  it("usage and agent activity count in-scope agents only for a scoped owner; a full owner sees all", async () => {
    const w = await world();
    let n = 0;
    for (const dm of [w.dms.ann, w.dms.out]) expect((await call(w.owner, "POST", `/api/conversations/${dm}/messages`, { text: "hello", clientMessageId: `u${++n}` })).status).toBeLessThan(300);
    await srv!.idle();
    const keys = (v: any) => (v.agents as any[]).map((a) => a.key ?? a.agentId).sort();
    expect(keys(await j(await call(w.owner, "GET", "/api/usage?range=today")))).toEqual(sorted([w.ids.ann, w.ids.out]));
    const mine = await call(w.max, "GET", "/api/usage?range=today");
    expect(mine.status).toBe(200);
    expect(keys(await j(mine))).toEqual([w.ids.ann]);
    expect(keys(await j(await call(w.owner, "GET", "/api/agents/activity?range=today")))).toEqual(expect.arrayContaining([w.ids.ann, w.ids.out]));
    const act = await call(w.max, "GET", "/api/agents/activity?range=today");
    expect(act.status).toBe(200);
    expect(keys(await j(act))).toEqual([w.ids.ann]);
  });
});

describe("D153 slice 2: decisions 3 and 4", () => {
  it("decision 3: a scoped owner gets no owner-route answer before enrolling 2FA", async () => {
    const w = await world();
    const held = await coOwner(w.owner, "kai@example.com", { agents: [w.ids.ann], orgNodes: [], vault: [] }, false);
    for (const p of ["/api/agents", `/api/agents/${w.ids.ann}/limits`, "/api/usage"]) {
      const r = await call(held, "GET", p);
      expect([p, r.status, (await j(r)).code]).toEqual([p, 403, "second_factor_required"]);
    }
  });

  it("decision 4: a full co-owner can't set, widen, narrow or remove a scope, nor edit an owner invite", async () => {
    const w = await world();
    const co = await coOwner(w.owner, "lee@example.com");
    expect((await call(co, "GET", "/api/people")).status).toBe(200); // a full owner otherwise
    for (const ownerScope of [{ agents: [w.ids.ann], orgNodes: [], vault: [] }, { agents: [w.ids.out], orgNodes: [w.ids.lead], vault: [] }, null]) {
      const r = await call(co, "PATCH", `/api/people/${w.maxId}`, { ownerScope });
      expect(r.status).toBe(403);
    }
    expect((await call(co, "POST", "/api/invite-links", { role: "owner", ownerScope: { agents: [w.ids.ann], orgNodes: [], vault: [] } })).status).toBe(403);
    const inv = await confirmed(w.owner, "POST", "/api/invites", { email: "ola@example.com", role: "owner", ownerScope: { agents: [w.ids.ann], orgNodes: [], vault: [] } });
    const iid = (await j(inv)).id as string;
    for (const body of [{ role: "member" }, { role: "owner" }, { role: "owner", ownerScope: null }]) {
      const r = await call(co, "PUT", `/api/invites/${iid}`, body);
      expect([JSON.stringify(body), r.status]).toEqual([JSON.stringify(body), 403]);
    }
    expect(((await j(await call(w.owner, "GET", "/api/invites"))).invites as any[]).find((i) => i.id === iid).grants).toMatchObject({ role: "owner", ownerScope: { agents: [w.ids.ann] } });
  });
});
