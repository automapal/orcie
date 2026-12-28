// Author: automapal-orcie-be-2
// QA-2 of #1704 (PRs 1264 and 1276), merged with main: bypass attempts on several code-host tokens per host by repository
// path and on the owner's "allow anyway" (allowUnscoped). The path only picks among tokens (vault.proto "Several tokens for
// one host"); these tests check that no path trick picks a token it shouldn't, and that "allow anyway", which applies to
// every grantee of the entry, is a full owner's call: a D153 scoped owner neither sets it nor clears it.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { VaultEntryView } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createCodeHost, pickCodeHostEntry } from "../../src/domain/code-host.js";
import { base32Decode, codeAt } from "../../src/domain/totp.js";
import type { AgentRow } from "../../src/ports.js";
import { ownerSession } from "../../test-support/browser-auth.js";

// Fake tokens (never real ones).
const FINE_A = "github_pat_QA2FakeAcmeToken_000000000000";
const FINE_B = "github_pat_QA2FakeAppToken_0000000000000";
const CLASSIC = "ghp_QA2FakeClassicToken_00000000000000";
const AT = "2026-12-26T10:00:00.000Z";
const j = async (r: Response) => (await r.json()) as any;
const view = (over: Partial<VaultEntryView>): VaultEntryView => ({ id: "v_aaaaaaaaaaaa", service: "gh", account: "x-access-token", grantedTo: ["dev-ada"], short: false, createdAt: AT, updatedAt: AT, unscopedAgents: [],
  kind: "code_host", host: "github.com", access: "read", grantPrefixes: [], excludePrefixes: [], ...over });
const agentRow = (over: Partial<AgentRow> = {}): AgentRow => ({ id: "dev-ada", name: "dev-ada", providerId: "claude", model: "m", dmId: "dm-dev-ada", role: "worker", cpus: 1, memoryMb: 512,
  profile: {} as AgentRow["profile"], web: false, browser: false, org: {} as AgentRow["org"], ...over }) as AgentRow;
const ADA = { id: "dev-ada", name: "dev-ada" };

describe("QA-2 #1704: a path never reaches a token outside it", () => {
  const acme = view({ id: "v_acme00000000", account: "acme", repoScope: "acme" });
  const app = view({ id: "v_app000000000", account: "app", repoScope: "acme/app" });
  const setup = (entries: VaultEntryView[]) => {
    const rows: string[] = [];
    const secrets: Record<string, string> = { v_acme00000000: FINE_A, v_app000000000: FINE_B };
    const vault = { codeHostEntries: (h: string) => (h === "github.com" ? entries : []), secretFor: (id: string) => secrets[id]! } as any;
    const ch = createCodeHost({ enabled: true, vault: () => vault, agent: () => agentRow(), containerProviders: new Set(["claude"]), agentTainted: () => false, sudo: () => false,
      audit: { record: (e: any) => { rows.push(e.detail); } } as any, clock: { now: () => new Date(AT) } as any });
    return { ch, rows };
  };
  const ctx = { agentId: "dev-ada", conversationId: "dm-dev-ada", tainted: false } as any;

  it("traversal, encoding, empty segments and look-alike prefixes are refused or miss; never the wider or the narrower token by accident", () => {
    const { ch } = setup([acme, app]);
    for (const p of ["acme/app/../x", "acme/./app", "acme%2fapp", "acme//app", "/acme/app", "acme\\app", "acme/app\n", "acme/app?x=1", "acme/app#x", " acme/app"])
      expect([p, ch.credential(ctx, "github.com", p)]).toEqual([p, { refused: "bad_path" }]);
    // A path that only shares a prefix with an entry's, not whole segments, is not under it.
    expect(ch.credential(ctx, "github.com", "acme-evil/app")).toEqual({ refused: "no_match" });
    expect(ch.credential(ctx, "github.com", "acmeapp")).toEqual({ refused: "no_match" });
    expect(ch.credential(ctx, "github.com", "acme/application")).toEqual({ username: "acme", password: FINE_A });
    // Case, a trailing slash and .git do not change which one is picked.
    for (const p of ["ACME/App", "acme/app/", "acme/app.git", "Acme/App.GIT/", "acme/app/sub/deeper"])
      expect([p, ch.credential(ctx, "github.com", p)]).toEqual([p, { username: "app", password: FINE_B }]);
    // Another owner's repository gets neither.
    expect(ch.credential(ctx, "github.com", "other/app")).toEqual({ refused: "no_match" });
  });

  it("a path that matches two tokens equally is ambiguous, never one of them", () => {
    const twin = view({ id: "v_twin00000000", account: "twin", repoScope: "acme/app" }); // as stored: the vault normalises repoScope
    expect(pickCodeHostEntry([app, twin], ADA, "acme/app/x")).toBe("ambiguous");
    expect(pickCodeHostEntry([app, twin], ADA, "acme/app")).toBe("ambiguous");
    // A longer, more specific path still beats them both only when it is under it.
    const deep = view({ id: "v_deep00000000", repoScope: "acme/app/x" });
    expect(pickCodeHostEntry([app, twin, deep], ADA, "acme/app/x/y")).toBe(deep);
    expect(pickCodeHostEntry([app, twin, deep], ADA, "acme/app/y")).toBe("ambiguous");
  });

  it("an id grant for another repository is not passed over for a prefix grant that would match (fail closed)", () => {
    const byId = view({ id: "v_byid00000000", repoScope: "acme/app" });
    const byPrefix = view({ id: "v_bypre0000000", grantedTo: [], grantPrefixes: ["dev-"] });
    expect(pickCodeHostEntry([byId, byPrefix], ADA, "other/x")).toBe("no_match");
    // An excluded agent gets nothing at all, path or not.
    const excluded = view({ id: "v_excl00000000", excludePrefixes: ["DEV-"], repoScope: "acme" });
    expect(pickCodeHostEntry([excluded], ADA, "acme/x")).toBeUndefined();
  });

  it("a token used outside its repo path: refused no_match with the path; with no path the only entry is given (the path picks, it does not limit)", () => {
    const { ch, rows } = setup([app]);
    expect(ch.credential(ctx, "github.com", "acme/other")).toEqual({ refused: "no_match" });
    expect(ch.credential(ctx, "github.com", "acme")).toEqual({ refused: "no_match" });
    // vault.proto: the repo path is "used only to pick". The token itself (fine-grained) is what limits the repositories.
    expect(ch.credential(ctx, "github.com")).toEqual({ username: "app", password: FINE_B });
    expect(rows.join("\n")).not.toContain("github_pat_");
  });
});

// The server, a full owner and a D153 scoped owner holding the Lead subtree and the code-host entry.
let dir = "", keyDir = "", srv: RunningServer | undefined;
type Who = { cookie: string; csrf: string };
const call = (who: Who | undefined, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, {
  method, headers: { ...(who ? { cookie: who.cookie, "x-csrf-token": who.csrf } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});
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
const service = () => readFileSync(join(dir, "service-token"), "utf8").trim();
const control = (path: string, body: unknown) => fetch(`${srv!.url}${path}`, { method: "POST", headers: { authorization: `Bearer ${service()}`, "content-type": "application/json" }, body: JSON.stringify(body) });
const turns = async () => (await j(await fetch(`${srv!.url}/api/test/turns`, { headers: { authorization: `Bearer ${service()}` } }))).turns as any[];
let n = 0;
async function gitCredential(s: Who, a: { id: string; dmId: string }, host: string, path?: string) {
  const before = (await turns()).at(-1)?.seq ?? 0;
  expect((await control("/api/test/script", { replies: [{ text: "done", tools: [{ name: "git_credential", args: { host, ...(path !== undefined ? { path } : {}) } }] }] })).status).toBe(200);
  expect((await call(s, "POST", `/api/conversations/${a.dmId}/messages`, { text: `go ${++n}`, clientMessageId: `qa2-${n}` })).status).toBeLessThan(300);
  await srv!.idle();
  return (await turns()).find((x) => x.seq > before && x.agentId === a.id).toolResults[0] as { ok: boolean; out: string };
}
const audit = async (s: Who, kind: string) => ((await j(await call(s, "GET", `/api/audit?kind=${kind}`))).entries as any[]).map((r) => r.detail as string);
const viewOf = async (s: Who, id: string) => (await j(await call(s, "GET", "/api/vault"))).entries.find((e: any) => e.id === id);

async function world() {
  const owner = await ownerSession(srv!.url, dir, true);
  const hire = async (name: string, sudo: boolean, manager = "") => {
    const r = await call(owner, "POST", "/api/agents", { name, providerId: "fake" });
    expect(r.status).toBe(201);
    const a = (await j(r)) as { id: string; dmId: string };
    if (manager) expect((await call(owner, "PATCH", `/api/agents/${a.id}`, { org: { manager } })).status).toBe(200);
    expect((await call(owner, "PUT", `/api/agents/${a.id}/sudo`, { on: sudo })).status).toBe(200);
    return a;
  };
  const lead = await hire("Lead", false), ann = await hire("Ann", false, lead.id), root = await hire("Root", true);
  const c = await j(await call(owner, "POST", "/api/vault", { kind: "code_host", service: "gh-classic", host: "github.com", secret: CLASSIC }));
  const made = await confirmed(owner, "POST", "/api/invite-links", { role: "owner", ownerScope: { agents: [], orgNodes: [lead.id], vault: [c.id] } });
  expect(made.status).toBe(201);
  const t = String((await j(made)).url).split("/join/")[1]!;
  const joined = await call(undefined, "POST", `/api/join/${t}/password`, { email: "max@example.com", password: "correct horse battery" });
  expect(joined.status).toBe(201);
  const held = await whoOf(sidOf(joined));
  const en = await j(await call(held, "POST", "/api/2fa/enroll", {}));
  const conf = await call(held, "POST", "/api/2fa/confirm", { code: codeAt(base32Decode(en.secret), Math.floor(Date.now() / 30_000)) });
  expect(conf.status).toBe(200);
  return { owner, max: await whoOf(sidOf(conf)), ann, root, c };
}

describe("QA-2 #1704: allow anyway through the server", () => {
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-qa2-chp-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-qa2-chpk-"));
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, hrProviderId: "fake", serverKeyPath: join(keyDir, "server.key") });
  });
  afterEach(async () => { await srv?.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true }); rmSync(keyDir, { recursive: true, force: true }); });

  it("a scoped owner cannot set allow anyway: it would reach an agent with sudo outside their scope", async () => {
    const w = await world();
    // The full owner grants the classic token to Ann (in Max's scope) and to Root (sudo, outside it): refused without allow anyway.
    expect((await j(await call(w.owner, "PUT", `/api/vault/${w.c.id}/grants`, { agentIds: [w.ann.id, w.root.id] }))).code).toBe("token_scope");
    expect((await call(w.owner, "PUT", `/api/vault/${w.c.id}/grants`, { agentIds: [w.ann.id] })).status).toBe(200);
    expect((await call(w.owner, "PUT", `/api/vault/${w.c.id}/grants`, { agentIds: [w.ann.id, w.root.id], allowUnscoped: false })).status).toBe(400);
    // Root is not granted yet; grant it by a prefix the scoped owner cannot touch either... the full owner adds Root while the flag is off.
    const fullOwnerGrant = await call(w.owner, "PUT", `/api/vault/${w.c.id}/grants`, { agentIds: [w.ann.id, w.root.id], allowUnscoped: true });
    expect(fullOwnerGrant.status).toBe(200);
    expect((await call(w.owner, "PUT", `/api/vault/${w.c.id}/grants`, { agentIds: [w.ann.id, w.root.id], allowUnscoped: false })).status).toBe(200);
    expect(await gitCredential(w.owner, w.root, "github.com")).toMatchObject({ ok: false, out: "no credential: token_scope:not_allowed" });
    // Max, scoped, sends only Ann (in scope) and asks for allow anyway: that would hand Root (sudo, outside the scope) the classic token.
    const r = await call(w.max, "PUT", `/api/vault/${w.c.id}/grants`, { agentIds: [w.ann.id], allowUnscoped: true });
    expect([r.status, (await j(r)).code]).toEqual([403, "full_owner_only"]);
    expect((await viewOf(w.owner, w.c.id)).allowUnscoped).toBeFalsy();
    expect(await gitCredential(w.owner, w.root, "github.com")).toMatchObject({ ok: false, out: "no credential: token_scope:not_allowed" });
    expect((await call(w.max, "PUT", `/api/vault/${w.c.id}/grants`, { agentIds: [w.ann.id], allowUnscoped: false })).status).toBe(403);
  });

  it("a scoped owner's grant keeps the full owner's allow anyway as it is, and Root keeps its grant", async () => {
    const w = await world();
    expect((await call(w.owner, "PUT", `/api/vault/${w.c.id}/grants`, { agentIds: [w.ann.id, w.root.id], allowUnscoped: true })).status).toBe(200);
    expect((await call(w.max, "PUT", `/api/vault/${w.c.id}/grants`, { agentIds: [] })).status).toBe(200);
    const e = await viewOf(w.owner, w.c.id);
    expect([e.allowUnscoped, e.grantedTo]).toEqual([true, [w.root.id]]);
    expect(await audit(w.owner, "vault.grant_scoped")).toEqual([]);
    expect(await gitCredential(w.owner, w.root, "github.com")).toEqual({ name: "git_credential", ok: true, out: "credential for x-access-token" });
  });

  it("a full owner's grant save without allowUnscoped (the web's) keeps allow anyway; only an explicit false clears it", async () => {
    const w = await world();
    expect((await call(w.owner, "PUT", `/api/vault/${w.c.id}/grants`, { agentIds: [w.ann.id, w.root.id], allowUnscoped: true })).status).toBe(200);
    // The web's grant save sends only the agents: on 1264 this cleared the flag and cut Root off.
    expect((await call(w.owner, "PUT", `/api/vault/${w.c.id}/grants`, { agentIds: [w.ann.id, w.root.id] })).status).toBe(200);
    expect((await viewOf(w.owner, w.c.id)).allowUnscoped).toBe(true);
    expect(await audit(w.owner, "vault.grant_scoped")).toEqual([]);
    expect(await gitCredential(w.owner, w.root, "github.com")).toEqual({ name: "git_credential", ok: true, out: "credential for x-access-token" });
    expect((await call(w.owner, "PUT", `/api/vault/${w.c.id}/grants`, { agentIds: [w.ann.id, w.root.id], allowUnscoped: false })).status).toBe(200);
    expect((await viewOf(w.owner, w.c.id)).allowUnscoped).toBeFalsy();
    expect(await audit(w.owner, "vault.grant_scoped")).toEqual([`${w.c.id} -> ${w.ann.id},${w.root.id}`]);
    expect(await gitCredential(w.owner, w.root, "github.com")).toMatchObject({ ok: false, out: "no credential: token_scope:not_allowed" });
  });

  it("a scoped owner granting an in-scope agent with sudo is still refused token_scope, the entry's allow anyway notwithstanding", async () => {
    const w = await world();
    expect((await call(w.owner, "PUT", `/api/agents/${w.ann.id}/sudo`, { on: true })).status).toBe(200);
    expect((await call(w.owner, "PUT", `/api/vault/${w.c.id}/grants`, { agentIds: [w.root.id], allowUnscoped: true })).status).toBe(200);
    const r = await call(w.max, "PUT", `/api/vault/${w.c.id}/grants`, { agentIds: [w.ann.id] });
    expect([r.status, (await j(r)).code]).toEqual([400, "token_scope"]);
    expect((await viewOf(w.owner, w.c.id)).grantedTo).toEqual([w.root.id]);
  });

  it("allow anyway set while no grantee has sudo covers no one: sudo turned on later is refused token_scope, audited, until a full owner confirms again", async () => {
    const w = await world();
    expect((await call(w.owner, "PUT", `/api/vault/${w.c.id}/grants`, { agentIds: [w.ann.id], allowUnscoped: true })).status).toBe(200);
    expect(await audit(w.owner, "vault.grant_unscoped")).toEqual([`${w.c.id} -> ${w.ann.id} covers none`]);
    expect((await call(w.owner, "PUT", `/api/agents/${w.ann.id}/sudo`, { on: true })).status).toBe(200);
    // #1704 follow-up [automapal-orcie-be-2]: on main Ann got the classic token here with no new confirm.
    expect(await gitCredential(w.owner, w.ann, "github.com")).toMatchObject({ ok: false, out: "no credential: token_scope:not_allowed" });
    expect(await audit(w.owner, "codehost.use")).toContain("github.com refused token_scope:not_allowed");
    // The web's grant save (no allowUnscoped) keeps the flag but adds no one to it.
    expect((await call(w.owner, "PUT", `/api/vault/${w.c.id}/grants`, { agentIds: [w.ann.id] })).status).toBe(200);
    expect((await viewOf(w.owner, w.c.id)).allowUnscoped).toBe(true);
    expect(await gitCredential(w.owner, w.ann, "github.com")).toMatchObject({ ok: false, out: "no credential: token_scope:not_allowed" });
    // A full owner's true again covers Ann now, audited.
    expect((await call(w.owner, "PUT", `/api/vault/${w.c.id}/grants`, { agentIds: [w.ann.id], allowUnscoped: true })).status).toBe(200);
    expect(await audit(w.owner, "vault.grant_unscoped")).toContain(`${w.c.id} -> ${w.ann.id} covers ${w.ann.id}`);
    expect(await gitCredential(w.owner, w.ann, "github.com")).toEqual({ name: "git_credential", ok: true, out: "credential for x-access-token" });
  });

  it("the entry view lists who allow anyway covers (unscopedAgents), so the web can show a sudo grantee that needs a new confirm", async () => {
    // #1704 follow-up [automapal-orcie-be-2]: on main the view had allowUnscoped only, never who it covers.
    const w = await world();
    expect((await call(w.owner, "PUT", `/api/vault/${w.c.id}/grants`, { agentIds: [w.ann.id, w.root.id], allowUnscoped: true })).status).toBe(200);
    expect((await viewOf(w.owner, w.c.id)).unscopedAgents).toEqual([w.root.id]); // Ann has no sudo: not covered
    // Ann gets sudo later: granted, flag on, not covered; this is the "re-confirm needed" case.
    expect((await call(w.owner, "PUT", `/api/agents/${w.ann.id}/sudo`, { on: true })).status).toBe(200);
    const before = await viewOf(w.owner, w.c.id);
    expect([before.allowUnscoped, [...before.grantedTo].sort(), before.unscopedAgents]).toEqual([true, [w.ann.id, w.root.id].sort(), [w.root.id]]);
    const again = await call(w.owner, "PUT", `/api/vault/${w.c.id}/grants`, { agentIds: [w.ann.id, w.root.id], allowUnscoped: true });
    expect((await j(again)).unscopedAgents).toEqual([w.ann.id, w.root.id].sort());
    expect((await viewOf(w.owner, w.c.id)).unscopedAgents).toEqual([w.ann.id, w.root.id].sort());
    // D153: Max (scoped to Lead's subtree) sees only the agents in scope, as with grantedTo.
    const seen = await viewOf(w.max, w.c.id);
    expect([seen.grantedTo, seen.unscopedAgents]).toEqual([[w.ann.id], [w.ann.id]]);
    // Off again: empty.
    expect((await call(w.owner, "PUT", `/api/vault/${w.c.id}/grants`, { agentIds: [], allowUnscoped: false })).status).toBe(200);
    const off = await viewOf(w.owner, w.c.id);
    expect([off.allowUnscoped, off.unscopedAgents]).toEqual([undefined, []]);
    // On with no grantee with sudo: covers none.
    expect((await call(w.owner, "PUT", `/api/agents/${w.ann.id}/sudo`, { on: false })).status).toBe(200);
    expect((await call(w.owner, "PUT", `/api/vault/${w.c.id}/grants`, { agentIds: [w.ann.id], allowUnscoped: true })).status).toBe(200);
    const none = await viewOf(w.owner, w.c.id);
    expect([none.allowUnscoped, none.unscopedAgents]).toEqual([true, []]);
  });

  it("a new agent with sudo granted later is not covered by the kept allow anyway: refused at grant, and at use if sudo comes after the grant", async () => {
    const w = await world();
    expect((await call(w.owner, "PUT", `/api/vault/${w.c.id}/grants`, { agentIds: [w.root.id], allowUnscoped: true })).status).toBe(200);
    expect(await gitCredential(w.owner, w.root, "github.com")).toEqual({ name: "git_credential", ok: true, out: "credential for x-access-token" });
    // Ann has sudo now and is granted without a new confirm: refused, as before.
    expect((await call(w.owner, "PUT", `/api/agents/${w.ann.id}/sudo`, { on: true })).status).toBe(200);
    const r = await call(w.owner, "PUT", `/api/vault/${w.c.id}/grants`, { agentIds: [w.root.id, w.ann.id] });
    expect([r.status, (await j(r)).code]).toEqual([400, "token_scope"]);
    // Granted while without sudo (kept flag), then sudo on: still refused at use; Root, confirmed, keeps it.
    expect((await call(w.owner, "PUT", `/api/agents/${w.ann.id}/sudo`, { on: false })).status).toBe(200);
    expect((await call(w.owner, "PUT", `/api/vault/${w.c.id}/grants`, { agentIds: [w.root.id, w.ann.id] })).status).toBe(200);
    expect((await call(w.owner, "PUT", `/api/agents/${w.ann.id}/sudo`, { on: true })).status).toBe(200);
    expect(await gitCredential(w.owner, w.ann, "github.com")).toMatchObject({ ok: false, out: "no credential: token_scope:not_allowed" });
    expect(await gitCredential(w.owner, w.root, "github.com")).toEqual({ name: "git_credential", ok: true, out: "credential for x-access-token" });
    // A grantee dropped and granted again is not covered either: the confirm was for the grant it had.
    expect((await call(w.owner, "PUT", `/api/vault/${w.c.id}/grants`, { agentIds: [w.ann.id] })).status).toBe(200);
    expect((await call(w.owner, "PUT", `/api/vault/${w.c.id}/grants`, { agentIds: [w.ann.id, w.root.id] })).status).toBe(400);
  });
});
