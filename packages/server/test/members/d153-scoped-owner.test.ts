// D153 slice 1: a scoped co-owner (docs/design/d153-scoped-owners.md): data and enforcement. [automapal-orcie-be]
import { base32Decode, codeAt } from "../../src/domain/totp.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { canSend } from "../../src/domain/stream-filter.js";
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
  return { owner, max, maxId, ids, rooms, agent };
}
const audits = async (who: Who) => (await j(await call(who, "GET", "/api/audit"))).entries as Array<{ kind: string; detail: string }>;

describe("D153 a scoped owner's routes", () => {
  it("in-scope agent and conversation routes work; the same route on an out-of-scope id is 404 and audited", async () => {
    const w = await world();
    expect((await call(w.max, "GET", `/api/agents/${w.ids.ann}/limits`)).status).toBe(200);
    expect((await call(w.max, "GET", `/api/agents/${w.ids.ann}/runbooks`)).status).toBe(200);
    expect((await call(w.max, "GET", `/api/conversations/${w.rooms.in}/messages`)).status).toBe(200);
    for (const [m, p] of [["GET", `/api/agents/${w.ids.out}/limits`], ["GET", `/api/agents/${w.ids.out}/runbooks`], ["POST", `/api/agents/${w.ids.out}/pause`], ["GET", `/api/conversations/${w.rooms.out}/messages`], ["GET", `/api/conversations/${w.rooms.out}`]] as const) {
      const r = await call(w.max, m, p, m === "POST" ? {} : undefined);
      expect([p, r.status]).toEqual([p, 404]);
    }
    const refused = (await audits(w.owner)).filter((e) => e.kind === "owner.refused");
    expect(refused.some((e) => e.detail === `GET /api/agents/:id/limits (out of scope) (by ${w.maxId})`)).toBe(true);
  });

  it("routes not on the allowlist are 403 full_owner_only for a scoped owner and still work for a full owner", async () => {
    const w = await world();
    for (const [m, p] of [["GET", "/api/people"], ["GET", "/api/exports"], ["POST", "/api/invite-links"], ["POST", "/api/vault"], ["DELETE", `/api/vault/${w.ids.inV}`]] as const) {
      const r = await call(w.max, m, p, m === "GET" || m === "DELETE" ? undefined : {});
      expect([m, p, r.status, (await j(r)).code]).toEqual([m, p, 403, "full_owner_only"]);
    }
    expect((await call(w.owner, "GET", "/api/people")).status).toBe(200);
    const refused = (await audits(w.owner)).filter((e) => e.kind === "owner.refused" && e.detail.endsWith(`(by ${w.maxId})`) && !e.detail.includes("out of scope"));
    expect(refused.length).toBeGreaterThanOrEqual(5);
    expect((await call(w.max, "GET", "/api/audit")).status).toBe(200); // #1317 decision 6: in-scope rows only (d1317-scoped-audit) [automapal-orcie-be]
  });

  it("lists filter to the scope: agents, conversations, vault (grantedTo too)", async () => {
    const w = await world();
    expect((await call(w.owner, "PUT", `/api/vault/${w.ids.inV}/grants`, { agentIds: [w.ids.ann, w.ids.out] })).status).toBe(200);
    const agents = ((await j(await call(w.max, "GET", "/api/agents"))).agents as any[]).map((a) => a.id).sort();
    expect(agents).toEqual([w.ids.ann, w.ids.bo, w.ids.lead].sort());
    const convs = ((await j(await call(w.max, "GET", "/api/conversations"))).conversations as any[]).map((c) => c.id);
    expect(convs).toContain(w.rooms.in);
    expect(convs).not.toContain(w.rooms.out);
    expect(convs).not.toContain(w.rooms.mixed); // a room with an out-of-scope agent in it is not theirs
    const vault = (await j(await call(w.max, "GET", "/api/vault"))).entries as any[];
    expect(vault.map((e) => e.id)).toEqual([w.ids.inV]);
    expect(vault[0].grantedTo).toEqual([w.ids.ann]);
  });

  it("vault grants: only on entries in scope, only to in-scope agents; an out-of-scope agent's grant stays", async () => {
    const w = await world();
    expect((await call(w.owner, "PUT", `/api/vault/${w.ids.inV}/grants`, { agentIds: [w.ids.out] })).status).toBe(200);
    expect((await call(w.max, "PUT", `/api/vault/${w.ids.outV}/grants`, { agentIds: [w.ids.ann] })).status).toBe(404);
    expect((await call(w.max, "PUT", `/api/vault/${w.ids.inV}/grants`, { agentIds: [w.ids.out] })).status).toBe(404);
    const ok = await call(w.max, "PUT", `/api/vault/${w.ids.inV}/grants`, { agentIds: [w.ids.bo] });
    expect([ok.status, ok.status === 200 ? "" : await ok.clone().text()]).toEqual([200, ""]);
    expect((await j(ok)).grantedTo).toEqual([w.ids.bo]);
    const full = ((await j(await call(w.owner, "GET", "/api/vault"))).entries as any[]).find((e) => e.id === w.ids.inV);
    expect([...full.grantedTo].sort()).toEqual([w.ids.bo, w.ids.out].sort());
    // #1704 [automapal-orcie-be-4]: "allow anyway" (allowUnscoped) is the entry's, like the repository limits: full owners only.
    for (const allowUnscoped of [true, false]) {
      const r = await call(w.max, "PUT", `/api/vault/${w.ids.inV}/grants`, { agentIds: [w.ids.bo], allowUnscoped });
      expect([r.status, (await j(r)).code]).toEqual([403, "full_owner_only"]);
    }
  });

  it("hiring: only with a manager under an org node in scope, audited", async () => {
    const w = await world();
    const hired = await call(w.max, "POST", "/api/agents", { name: "Cy", providerId: "fake", manager: w.ids.ann });
    expect(hired.status).toBe(201);
    expect((await j(hired)).org?.manager).toBe(w.ids.ann);
    expect((await audits(w.owner)).some((e) => e.kind === "agent.hired_scoped")).toBe(true);
    const outside = await call(w.max, "POST", "/api/agents", { name: "Dee", providerId: "fake", manager: w.ids.out });
    expect([outside.status, (await j(outside)).code]).toEqual([403, "out_of_scope"]);
    const none = await call(w.max, "POST", "/api/agents", { name: "Eve", providerId: "fake" });
    expect([none.status, (await j(none)).code]).toEqual([403, "out_of_scope"]);
  });

  it("an agents-only scope cannot hire, even under a listed agent", async () => {
    const w = await world((ids) => ({ agents: [ids.ann], orgNodes: [], vault: [] }));
    const r = await call(w.max, "POST", "/api/agents", { name: "Cy", providerId: "fake", manager: w.ids.ann });
    expect([r.status, (await j(r)).code]).toEqual([403, "out_of_scope"]);
  });

  it("org moves: one that keeps the scope is allowed; one that moves an agent out, or a person manager, is refused", async () => {
    const w = await world();
    expect((await call(w.max, "PATCH", `/api/agents/${w.ids.bo}`, { org: { manager: w.ids.ann } })).status).toBe(200);
    const outward = await call(w.max, "PATCH", `/api/agents/${w.ids.bo}`, { org: { manager: w.ids.out } });
    expect([outward.status, (await j(outward)).code]).toEqual([403, "out_of_scope"]);
    const loose = await call(w.max, "PATCH", `/api/agents/${w.ids.bo}`, { org: { manager: "" } });
    expect([loose.status, (await j(loose)).code]).toEqual([403, "out_of_scope"]);
    const person = await call(w.max, "PATCH", `/api/agents/${w.ids.bo}`, { org: { managerPerson: w.maxId } });
    expect([person.status, (await j(person)).code]).toEqual([403, "full_owner_only"]);
    expect((await call(w.max, "PATCH", `/api/agents/${w.ids.out}`, { org: { manager: w.ids.ann } })).status).toBe(404);
  });

  it("rooms: only with in-scope agents", async () => {
    const w = await world();
    expect((await call(w.max, "POST", "/api/rooms", { title: "ops", agentIds: [w.ids.out] })).status).toBe(404);
    const made = await call(w.max, "POST", "/api/rooms", { title: "team", agentIds: [w.ids.ann] });
    expect(made.status).toBe(201);
    const room = await j(made);
    const rid = room.id as string;
    expect((await call(w.max, "POST", `/api/rooms/${rid}/members`, { agentId: w.ids.out })).status).toBe(404);
    expect((await call(w.max, "POST", `/api/rooms/${rid}/members`, { agentId: w.ids.bo })).status).toBeLessThan(300);
    // #1659 slice 3 [automapal-orcie-be-4] (lead #7854): people and admins are full-owner-only, even in a room the scoped owner
    // made: adding a person, appointing or removing an admin answer 403 full_owner_only; the admins list says canManage false.
    for (const r of [
      await call(w.max, "POST", `/api/rooms/${rid}/members`, { personId: w.maxId }),
      await call(w.max, "PUT", `/api/rooms/${rid}/admins/${w.maxId}`),
      await call(w.max, "DELETE", `/api/rooms/${rid}/admins/${w.maxId}`),
    ]) expect([r.status, (await j(r)).code]).toEqual([403, "full_owner_only"]);
    const admins = await call(w.max, "GET", `/api/rooms/${rid}/admins`);
    expect([admins.status, (await j(admins)).canManage]).toEqual([200, false]);
    expect((await j(await call(w.owner, "GET", `/api/rooms/${rid}/admins`))).canManage).toBe(true);
  });

  it("scope data: bad ids are bad_scope; only a full owner sets or clears it with PATCH people", async () => {
    const w = await world();
    expect((await j(await call(w.owner, "POST", "/api/invite-links", { role: "owner", ownerScope: { agents: ["nope"], orgNodes: [], vault: [] } }))).code).toBe("bad_scope");
    expect((await j(await call(w.owner, "POST", "/api/invite-links", { role: "owner", ownerScope: { agents: [], orgNodes: [], vault: ["nope"] } }))).code).toBe("bad_scope");
    expect((await j(await call(w.owner, "POST", "/api/invite-links", { role: "member", ownerScope: { agents: [], orgNodes: [], vault: [] } }))).code).toMatch(/bad_scope|bad_link|bad_grants/);
    const set = await confirmed(w.owner, "PATCH", `/api/people/${w.maxId}`, { ownerScope: { agents: [w.ids.out], orgNodes: [], vault: [] } });
    expect(set.status).toBe(200);
    expect((await j(set)).ownerScope).toEqual({ agents: [w.ids.out], orgNodes: [], vault: [] });
    // D153 UI [automapal-orcie-fe-2]: People lists a scoped co-owner's scope, and nothing for a full owner.
    const listed = async () => ((await j(await call(w.owner, "GET", "/api/people"))).people as any[]);
    expect((await listed()).find((p) => p.id === w.maxId).ownerScope).toEqual({ agents: [w.ids.out], orgNodes: [], vault: [] });
    expect((await listed()).find((p) => p.id === "owner").ownerScope).toBeUndefined();
    expect((await call(w.max, "GET", `/api/agents/${w.ids.out}/limits`)).status).toBe(200);
    expect((await call(w.max, "GET", `/api/agents/${w.ids.ann}/limits`)).status).toBe(404);
    expect((await call(w.max, "PATCH", `/api/people/${w.maxId}`, { ownerScope: null })).status).toBe(403);
    const cleared = await confirmed(w.owner, "PATCH", `/api/people/${w.maxId}`, { ownerScope: null });
    expect((await j(cleared)).ownerScope).toBeNull();
    expect((await listed()).find((p) => p.id === w.maxId).ownerScope).toBeUndefined();
    expect((await call(w.max, "GET", "/api/people")).status).toBe(200);
  });

  it("editing a scoped owner invite keeps its scope unless the edit sends a new one or null", async () => {
    const w = await world();
    const scope = { agents: [], orgNodes: [w.ids.lead], vault: [w.ids.inV] };
    const made = await confirmed(w.owner, "POST", "/api/invites", { email: "zoe@example.com", role: "owner", ownerScope: scope });
    expect(made.status).toBe(201);
    const iid = (await j(made)).id as string;
    const stored = async () => ((await j(await call(w.owner, "GET", "/api/invites"))).invites as any[]).find((i) => i.id === iid).grants.ownerScope ?? null;
    expect((await call(w.owner, "PUT", `/api/invites/${iid}`, { role: "owner" })).status).toBe(200);
    expect(await stored()).toEqual(scope);
    const other = { agents: [w.ids.out], orgNodes: [], vault: [] };
    expect((await confirmed(w.owner, "PUT", `/api/invites/${iid}`, { role: "owner", ownerScope: other })).status).toBe(200);
    expect(await stored()).toEqual(other);
    expect((await j(await call(w.owner, "PUT", `/api/invites/${iid}`, { role: "owner", ownerScope: { agents: ["nope"] } }))).code).toBe("bad_scope");
    expect((await confirmed(w.owner, "PUT", `/api/invites/${iid}`, { role: "owner", ownerScope: null })).status).toBe(200);
    expect(await stored()).toBeNull();
  });

  it("the requests list only covers in-scope agents", async () => {
    const w = await world();
    const r = await j(await call(w.max, "GET", "/api/requests"));
    expect(Array.isArray(r.requests)).toBe(true);
    expect((r.requests as any[]).every((q) => [w.ids.lead, w.ids.ann, w.ids.bo].includes(q.agentId))).toBe(true);
  });
});

describe("D153 the stream filter for a scoped owner", () => {
  const v = { role: "owner" as const, scope: (a: string) => a === "in" };
  it("passes conversation-bound events and in-scope agent events; withholds the rest", () => {
    expect(canSend(v, { type: "message", message: { conversationId: "c1" } })).toBe(true);
    expect(canSend(v, { type: "conversation", conversationId: "c1" })).toBe(true);
    expect(canSend(v, { type: "conversation" })).toBe(false);
    expect(canSend(v, { type: "agent", agentId: "in" })).toBe(true);
    expect(canSend(v, { type: "agent", agentId: "out" })).toBe(false);
    expect(canSend(v, { type: "typing", agentId: "out", conversationId: "c1" })).toBe(false);
    expect(canSend(v, { type: "people" })).toBe(false);
    expect(canSend(v, { type: "resync" })).toBe(true);
    expect(canSend({ role: "owner" }, { type: "people" })).toBe(true);
  });
});

// #484 follow-up [automapal-orcie-fe-2]: the session tells the page it is scoped, so the page skips the routes that would 403.
describe("D153 a scoped owner's session", () => {
  it("says scopedOwner and offers none of the full-owner route groups; the full owner's session is unchanged", async () => {
    const w = await world();
    const mine = await j(await call(w.max, "GET", "/api/session"));
    expect(mine.role).toBe("owner");
    expect(mine.scopedOwner).toBe(true);
    for (const k of ["vm", "invites", "exports", "drain", "sharedAgents", "lan", "tailscale"]) expect([k, mine.features?.[k]]).not.toEqual([k, true]);
    const full = await j(await call(w.owner, "GET", "/api/session"));
    expect(full.scopedOwner).toBeUndefined();
    expect(full.features.drain).toBe(true);
    expect(full.features.exports).toBe(true);
  });
});
