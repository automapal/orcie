// D66: the code-host credential (spec 02.5, 07.6; scenario 29). A vault entry of kind code_host, granted per agent and by name
// prefix, with exclusions by name prefix. Through the real server: git's helper in an agent's container is played by the fake
// provider's git_credential call, which asks over the same turn path a container's helper does. Never given to the HR agent,
// external agents, host-session agents or an excluded agent; never through vault_list or vault_get; never in a tainted turn;
// every ask audited codehost.use without the token.
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { VaultEntryView } from "@orcie/contract";
import { CODE_HOST_CONTAINER_PROVIDERS, startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { codeHostEligibility, codeHostGrant, createCodeHost, pickCodeHostEntry } from "../../src/domain/code-host.js";
import type { AgentRow } from "../../src/ports.js";
import { ownerSession } from "../../test-support/browser-auth.js";

const TOKEN = "github_pat_CanaryCodeHostToken_0123456789";
const j = (r: Response) => r.json() as Promise<any>;

const AT = "2026-12-06T10:00:00.000Z";
const view = (over: Partial<VaultEntryView>): VaultEntryView => ({ id: "v_aaaaaaaaaaaa", service: "gh", account: "x-access-token", grantedTo: [], short: false, createdAt: AT, updatedAt: AT, unscopedAgents: [],
  kind: "code_host", host: "github.com", access: "read", grantPrefixes: [], excludePrefixes: [], ...over });
const agent = (over: Partial<AgentRow>): AgentRow => ({ id: "dev-ada", name: "dev-ada", providerId: "claude", model: "m", dmId: "dm-dev-ada", role: "worker", cpus: 1, memoryMb: 512,
  profile: {} as AgentRow["profile"], web: false, browser: false, org: {} as AgentRow["org"], ...over }) as AgentRow;

describe("who gets a code-host entry (D66)", () => {
  it("by id or name prefix (case-insensitive); an exclusion beats both", () => {
    const e = view({ grantedTo: ["ops-1"], grantPrefixes: ["Dev-"], excludePrefixes: ["dev-intern"] });
    expect(codeHostGrant(e, { id: "ops-1", name: "ops-1" })).toBe("id");
    expect(codeHostGrant(e, { id: "x", name: "DEV-ada" })).toBe("prefix");
    expect(codeHostGrant(e, { id: "x", name: "dev-intern-2" })).toBeUndefined();
    expect(codeHostGrant(view({ grantedTo: ["dev-intern-3"], excludePrefixes: ["dev-intern"] }), { id: "dev-intern-3", name: "dev-intern-3" })).toBeUndefined();
    expect(codeHostGrant(e, { id: "x", name: "qa" })).toBeUndefined();
    expect(codeHostGrant(view({ kind: "login", grantedTo: ["x"] }), { id: "x", name: "x" })).toBeUndefined();
    expect(codeHostGrant(view({ short: true, grantedTo: ["x"] }), { id: "x", name: "x" })).toBeUndefined();
  });
  it("an id grant beats a prefix grant; two at the same level are ambiguous, never picked from", () => {
    const byId = view({ id: "v_byid00000000", grantedTo: ["dev-ada"] }), byPrefix = view({ id: "v_bypre0000000", grantPrefixes: ["dev"] });
    const a = { id: "dev-ada", name: "dev-ada" };
    expect(pickCodeHostEntry([byPrefix, byId], a)).toBe(byId);
    expect(pickCodeHostEntry([byPrefix], a)).toBe(byPrefix);
    // #1264 [automapal-orcie-be-4]: by prefix, the more specific grant wins ("dev" over "d"); prefixes as long tie.
    expect(pickCodeHostEntry([byPrefix, view({ id: "v_other0000000", grantPrefixes: ["d"] })], a)).toBe(byPrefix);
    expect(pickCodeHostEntry([byPrefix, view({ id: "v_other0000000", grantPrefixes: ["DEV"] })], a)).toBe("ambiguous");
    expect(pickCodeHostEntry([byId, view({ id: "v_other0000000", grantedTo: ["dev-ada"] })], a)).toBe("ambiguous");
    expect(pickCodeHostEntry([], a)).toBeUndefined();
  });
  it("never the HR agent or an external or host-session agent; sudo is no refusal (owner, #59)", () => {
    const o = { containerProviders: new Set(["claude", "openai"]) };
    expect(codeHostEligibility(agent({}), o)).toEqual({ ok: true });
    expect(codeHostEligibility(agent({ role: "hr" }), o)).toEqual({ ok: false, reason: "hr" });
    expect(codeHostEligibility(agent({ providerId: "external" }), o)).toEqual({ ok: false, reason: "not_container" });
    expect(codeHostEligibility(agent({ providerId: "host-session" }), o)).toEqual({ ok: false, reason: "not_container" });
    // D150: deepseek runs its turns in the container (DeepSeek Harness); it must be eligible for the code-host credential.
    expect(CODE_HOST_CONTAINER_PROVIDERS).toContain("deepseek");
    expect(codeHostEligibility(agent({ providerId: "deepseek" }), { containerProviders: new Set(CODE_HOST_CONTAINER_PROVIDERS) })).toEqual({ ok: true });
  });
  it("at use: refuses an ineligible agent even with a matching grant, a tainted turn, and a clean turn while another is tainted; audits without the token", () => {
    const rows: Array<{ kind: string; detail?: string }> = [];
    const entries = [view({ grantPrefixes: [""], grantedTo: ["hr", "far", "sess", "dev-ada", "root"] })];
    const vault = { codeHostEntries: (h: string) => (h === "github.com" ? entries : []), secretFor: () => TOKEN } as any;
    const agents: Record<string, AgentRow> = {
      "dev-ada": agent({}), hr: agent({ id: "hr", name: "HR", role: "hr" }), far: agent({ id: "far", name: "far", providerId: "external" }),
      sess: agent({ id: "sess", name: "sess", providerId: "host-session" }), root: agent({ id: "root", name: "root" }),
    };
    const taintedElsewhere = new Set<string>();
    const ch = createCodeHost({ enabled: true, vault: () => vault, agent: (id) => agents[id], containerProviders: new Set(["claude"]), agentTainted: (id) => taintedElsewhere.has(id), sudo: (a) => a.id === "root",
      audit: { record: (e: any) => { rows.push(e); } } as any, clock: { now: () => new Date(AT) } as any });
    const ctx = (agentId: string, tainted = false) => ({ agentId, conversationId: `dm-${agentId}`, tainted });
    expect(ch.credential(ctx("dev-ada"), "GitHub.com")).toEqual({ username: "x-access-token", password: TOKEN });
    for (const [id, why] of [["hr", "hr"], ["far", "not_container"], ["sess", "not_container"]]) expect(ch.credential(ctx(id!), "github.com"), id).toEqual({ refused: why });
    expect(ch.credential(ctx("root"), "github.com")).toEqual({ username: "x-access-token", password: TOKEN }); // sudo: given (owner, #59)
    expect(ch.credential(ctx("dev-ada", true), "github.com")).toEqual({ refused: "tainted" });
    // D102: in relaxed mode a tainted turn gets the credential too (owner bug, 0.1.117: git push was still refused).
    expect(ch.credential({ ...ctx("dev-ada", true), relaxed: true }, "github.com")).toEqual({ username: "x-access-token", password: TOKEN });
    // D66: this turn is clean, but another turn of the same agent is tainted: that turn's shell can read this turn's hook token
    // from /proc (one container, one user), so nothing is given until it ends (D30, like the tool gate). Relaxed mode lifts it.
    taintedElsewhere.add("dev-ada");
    expect(ch.credential(ctx("dev-ada"), "github.com")).toEqual({ refused: "agent_tainted" });
    expect(ch.credential({ ...ctx("dev-ada"), relaxed: true }, "github.com")).toEqual({ username: "x-access-token", password: TOKEN });
    taintedElsewhere.delete("dev-ada");
    expect(ch.credential(ctx("dev-ada"), "gitlab.com")).toEqual({ refused: "not_granted" });
    expect(ch.credential(ctx("dev-ada"), "github.com:443\nx")).toEqual({ refused: "bad_host" });
    expect(createCodeHost({ enabled: false, vault: () => vault, agent: (id) => agents[id], containerProviders: new Set(["claude"]), agentTainted: () => false, audit: { record: () => undefined } as any, clock: { now: () => new Date(AT) } as any })
      .credential(ctx("dev-ada"), "github.com")).toEqual({ refused: "vault_off" });
    expect(rows.map((r) => r.detail)).toEqual([
      "v_aaaaaaaaaaaa github.com given read", "github.com refused hr", "github.com refused not_container", "github.com refused not_container",
      "v_aaaaaaaaaaaa github.com given read (sudo)", "github.com refused tainted", "v_aaaaaaaaaaaa github.com given read", "github.com refused agent_tainted", "v_aaaaaaaaaaaa github.com given read", "gitlab.com refused not_granted", "refused bad_host",
    ]);
    expect(rows.every((r) => r.kind === "codehost.use")).toBe(true);
    expect(JSON.stringify(rows)).not.toContain(TOKEN);
    // D145: relaxed mode lets a tainted turn have the credential.
    expect(ch.credential({ ...ctx("dev-ada", true), relaxed: true }, "github.com")).toEqual({ username: "x-access-token", password: TOKEN });
  });
});

describe("code-host credential through the server (D66, scenario 29)", () => {
  let dir: string; let keyDir: string; let srv: RunningServer;
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-ch-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-ch-key-"));
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, hrProviderId: "fake", serverKeyPath: join(keyDir, "server.key"), external: { host: "127.0.0.1", port: 0 } });
  });
  afterEach(async () => { await srv.stop(); rmSync(dir, { recursive: true, force: true }); rmSync(keyDir, { recursive: true, force: true }); });

  type S = { cookie: string; csrf: string };
  const call = (s: S, method: string, path: string, body?: unknown) =>
    fetch(`${srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const control = (path: string, body: unknown) => fetch(`${srv.url}${path}`, { method: "POST", headers: { authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  const turns = async () => (await j(await fetch(`${srv.url}/api/test/turns`, { headers: { authorization: `Bearer ${readFileSync(join(dir, "service-token"), "utf8").trim()}` } }))).turns as any[];
  let n = 0;
  /** One turn of the agent in its owner DM running `tools`; returns that turn's tool results. */
  async function run(s: S, a: { id: string; dmId: string }, tools: unknown[]) {
    const before = (await turns()).at(-1)?.seq ?? 0; // by seq: the fake keeps only its last turns
    expect((await control("/api/test/script", { replies: [{ text: "done", tools }] })).status).toBe(200);
    expect((await call(s, "POST", `/api/conversations/${a.dmId}/messages`, { text: `go ${++n}`, clientMessageId: `ch-${n}` })).status).toBeLessThan(300);
    await srv.idle();
    const t = (await turns()).find((x) => x.seq > before && x.agentId === a.id);
    expect(t, "the turn ran").toBeDefined();
    return t.toolResults as Array<{ name: string; ok: boolean; out: string }>;
  }
  const gitCredential = async (s: S, a: { id: string; dmId: string }, host = "github.com") => (await run(s, a, [{ name: "git_credential", args: { host } }]))[0]!;
  const hire = async (s: S, name: string, extra: Record<string, unknown> = {}) => { const r = await call(s, "POST", "/api/agents", { name, providerId: "fake", ...extra }); expect(r.status).toBe(201); const a = await j(r); await call(s, "PUT", `/api/agents/${a.id}/sudo`, { on: false }); return a; }; // D152: sudo is on by default; these tests start from off and turn it on where they mean it
  const createToken = async (s: S, body: Record<string, unknown> = {}) => call(s, "POST", "/api/vault", { kind: "code_host", service: "gh-read", host: "github.com", secret: TOKEN, ...body });

  it("the owner adds a code-host token: host required, no sign-in site, account defaults, access label; it never lists as a login", async () => {
    const s = await ownerSession(srv.url, dir, true);
    const c = await createToken(s);
    expect(c.status).toBe(201);
    const e = await j(c);
    expect(e).toMatchObject({ kind: "code_host", host: "github.com", access: "read", account: "x-access-token", grantedTo: [], grantPrefixes: [], excludePrefixes: [] });
    expect(e.url).toBeUndefined();
    expect((await createToken(s, { service: "gh2" , host: "not a host" })).status).toBe(400);
    expect((await createToken(s, { service: "gh3", host: undefined })).status).toBe(400);
    expect((await createToken(s, { service: "gh4", url: "https://github.com/login" })).status).toBe(400);
    expect((await createToken(s, { service: "gh5", access: "admin" })).status).toBe(400);
    // github.com needs a token, never the account password (owner's note on D66); other hosts aren't checked.
    const pw = await createToken(s, { service: "gh6", secret: "my-account-password-1" });
    expect([pw.status, await j(pw)]).toEqual([400, { error: "not_a_token" }]);
    expect((await createToken(s, { service: "gl", host: "gitlab.example", secret: "glpat-something-long" })).status).toBe(201);
    const pw2 = await call(s, "PATCH", `/api/vault/${e.id}`, { secret: "my-account-password-1" });
    expect([pw2.status, await j(pw2)]).toEqual([400, { error: "not_a_token" }]);
    expect((await call(s, "POST", "/api/vault", { service: "login1", account: "a", secret: TOKEN, host: "github.com" })).status).toBe(400); // host is code-host only
    const w = await j(await createToken(s, { service: "gh-write", account: "bot", access: "write" }));
    expect(w).toMatchObject({ account: "bot", access: "write" });
    // Change the access label; a sign-in site can't be set on it; the label can't be set on a login.
    expect(await j(await call(s, "PATCH", `/api/vault/${e.id}`, { access: "write" }))).toMatchObject({ access: "write" });
    expect((await call(s, "PATCH", `/api/vault/${e.id}`, { url: "https://github.com/login" })).status).toBe(400);
    const login = await j(await call(s, "POST", "/api/vault", { service: "site", account: "a", secret: TOKEN, url: "https://login.example/" }));
    expect(login.kind).toBe("login");
    expect((await call(s, "PATCH", `/api/vault/${login.id}`, { access: "read" })).status).toBe(400);
    // Prefixes are for code-host entries only.
    expect((await call(s, "PUT", `/api/vault/${login.id}/grants`, { agentIds: [], grantPrefixes: ["dev"] })).status).toBe(400);
    // No answer, audit row or file holds the token.
    const everything = JSON.stringify([await j(await call(s, "GET", "/api/vault")), await j(await call(s, "GET", "/api/audit"))]);
    expect(everything).not.toContain(TOKEN);
    for (const f of readdirSync(dir)) { try { expect(readFileSync(join(dir, f)).includes(Buffer.from(TOKEN)), f).toBe(false); } catch (x) { if ((x as NodeJS.ErrnoException).code !== "EISDIR") throw x; } }
  });

  it("grants: never the HR agent or an external agent (refused at the route); prefixes and exclusions are kept", async () => {
    const s = await ownerSession(srv.url, dir, true);
    const e = await j(await createToken(s));
    const dev = await hire(s, "dev-ada");
    const put = (body: unknown) => call(s, "PUT", `/api/vault/${e.id}/grants`, body);
    const hr = await put({ agentIds: ["hr"] });
    expect([hr.status, (await j(hr)).code]).toEqual([400, "grant_not_eligible"]);
    const ext = await j(await call(s, "POST", "/api/agents/external", { name: "far" }));
    const x = await put({ agentIds: [ext.agent.id] });
    expect([x.status, (await j(x)).code]).toEqual([400, "grant_not_container"]);
    expect((await put({ agentIds: [dev.id], grantPrefixes: ["x".repeat(65)] })).status).toBe(400);
    const ok = await j(await put({ agentIds: [dev.id], grantPrefixes: ["build-", "build-"], excludePrefixes: ["dev-intern"] }));
    expect(ok).toMatchObject({ grantedTo: [dev.id], grantPrefixes: ["build-"], excludePrefixes: ["dev-intern"] });
    const audit = (await j(await call(s, "GET", "/api/audit?kind=vault.grants"))).entries as any[];
    expect(audit.some((r) => r.detail === `${e.id} -> ${dev.id} prefixes 1 excluded 1`)).toBe(true);
  });

  it("scenario 29: a granted agent's git gets the token; an excluded agent, an ungranted one and the HR agent get nothing", async () => {
    const s = await ownerSession(srv.url, dir, true);
    const e = await j(await createToken(s));
    const dev = await hire(s, "dev-ada"), intern = await hire(s, "dev-intern-1"), qa = await hire(s, "qa-1");
    // Everyone (the empty-looking "d" covers both dev agents; "h" would cover HR), minus the interns.
    expect((await call(s, "PUT", `/api/vault/${e.id}/grants`, { agentIds: [intern.id], grantPrefixes: ["d", "H"], excludePrefixes: ["dev-intern"] })).status).toBe(200);
    expect(await gitCredential(s, dev)).toEqual({ name: "git_credential", ok: true, out: "credential for x-access-token" });
    // Excluded by prefix even though granted by id: nothing, so its git can't authenticate.
    expect(await gitCredential(s, intern)).toEqual({ name: "git_credential", ok: false, out: "no credential: not_granted" });
    expect(await gitCredential(s, qa)).toEqual({ name: "git_credential", ok: false, out: "no credential: not_granted" });
    expect(await gitCredential(s, { id: "hr", dmId: "dm-hr" })).toEqual({ name: "git_credential", ok: false, out: "no credential: hr" }); // "H" matches HR's name
    expect(await gitCredential(s, dev, "gitlab.com")).toMatchObject({ ok: false });
    // An exclusion added later applies at the next use.
    expect((await call(s, "PUT", `/api/vault/${e.id}/grants`, { agentIds: [], grantPrefixes: ["d"], excludePrefixes: ["DEV-"] })).status).toBe(200);
    expect(await gitCredential(s, dev)).toMatchObject({ ok: false });
    const rows = (await j(await call(s, "GET", "/api/audit?kind=codehost.use"))).entries as any[];
    const details = rows.map((r) => `${r.agentId} ${r.detail}`);
    expect(details).toEqual(expect.arrayContaining([`${dev.id} ${e.id} github.com given read`, `${intern.id} github.com refused not_granted`, `${qa.id} github.com refused not_granted`,
      "hr github.com refused hr", `${dev.id} gitlab.com refused not_granted`]));
    expect(JSON.stringify(rows)).not.toContain(TOKEN);
  });

  it("owner #59: an agent with sudo can be granted a code-host token and gets it at use, audited (sudo); its passwords too (D152)", async () => {
    const s = await ownerSession(srv.url, dir, true);
    const e = await j(await createToken(s));
    const dev = await hire(s, "dev-root"), old = await hire(s, "dev-old");
    expect((await call(s, "PUT", `/api/vault/${e.id}/grants`, { agentIds: [old.id] })).status).toBe(200);
    expect((await call(s, "PUT", `/api/agents/${dev.id}/sudo`, { on: true })).status).toBe(200);
    // A new code-host grant to an agent with sudo goes through.
    expect((await call(s, "PUT", `/api/vault/${e.id}/grants`, { agentIds: [old.id, dev.id] })).status).toBe(200);
    expect(await gitCredential(s, dev)).toMatchObject({ ok: true });
    // Turning sudo on for an agent holding only a code-host grant needs no confirm: nothing stops working.
    expect((await call(s, "PUT", `/api/agents/${old.id}/sudo`, { on: true })).status).toBe(200);
    expect(await gitCredential(s, old)).toMatchObject({ ok: true });
    const rows = (await j(await call(s, "GET", "/api/audit?kind=codehost.use"))).entries as any[];
    expect(rows.map((r) => `${r.agentId} ${r.detail}`)).toContain(`${dev.id} ${e.id} github.com given read (sudo)`);
    expect(JSON.stringify(rows)).not.toContain(TOKEN);
  });

  it("D73: an agent with sudo gets only a fine-grained token; a classic or OAuth token is refused token_scope at grant and at use", async () => {
    const s = await ownerSession(srv.url, dir, true);
    const classic = await j(await createToken(s, { service: "gh-classic", secret: "ghp_ClassicCodeHostToken_0123456789" }));
    const fine = await j(await createToken(s, { service: "gh-fine" }));
    const dev = await hire(s, "dev-root"), held = await hire(s, "held-1");
    expect((await call(s, "PUT", `/api/agents/${dev.id}/sudo`, { on: true })).status).toBe(200);
    // At the grant: the classic token is refused for the agent with sudo, and nothing is stored.
    const r = await call(s, "PUT", `/api/vault/${classic.id}/grants`, { agentIds: [dev.id] });
    expect(await j(r)).toEqual({ error: "bad_request", code: "token_scope", reason: "not_allowed" });
    expect(r.status).toBe(400);
    expect((await j(await call(s, "GET", "/api/vault"))).entries.find((e: any) => e.id === classic.id).grantedTo).toEqual([]);
    expect((await call(s, "PUT", `/api/vault/${fine.id}/grants`, { agentIds: [dev.id] })).status).toBe(200);
    expect(await gitCredential(s, dev)).toMatchObject({ ok: true });
    // At use: a classic grant held before sudo, or reached by prefix, is refused; turning sudo on lists it first.
    expect((await call(s, "PUT", `/api/vault/${fine.id}/grants`, { agentIds: [] })).status).toBe(200);
    expect((await call(s, "PUT", `/api/vault/${classic.id}/grants`, { agentIds: [held.id] })).status).toBe(200);
    expect(await gitCredential(s, held)).toMatchObject({ ok: true });
    expect((await call(s, "PUT", `/api/agents/${held.id}/sudo`, { on: true })).status).toBe(200); // D152: no 409 any more; the grant is refused at use
    expect(await gitCredential(s, held)).toEqual({ name: "git_credential", ok: false, out: "no credential: token_scope:not_allowed" });
    expect((await call(s, "PUT", `/api/vault/${classic.id}/grants`, { agentIds: [], grantPrefixes: ["dev-"] })).status).toBe(200);
    expect(await gitCredential(s, dev)).toMatchObject({ ok: false });
    // OAuth tokens (gho_) can't be stored for github.com at all (not_a_token), so they never reach an agent.
    expect((await createToken(s, { service: "gh-oauth", secret: "gho_OAuthCodeHostToken_0123456789" })).status).toBe(400);
    const rows = (await j(await call(s, "GET", "/api/audit?kind=codehost.use"))).entries as any[];
    expect(rows.map((x) => `${x.agentId} ${x.detail}`)).toEqual(expect.arrayContaining([`${held.id} github.com refused token_scope:not_allowed`, `${dev.id} github.com refused token_scope:not_allowed`]));
    expect(JSON.stringify(rows)).not.toContain("ghp_Classic");
  });

  it("vault_list and vault_get never show or return a code-host token, even to its grantee", async () => {
    const s = await ownerSession(srv.url, dir, true);
    const e = await j(await createToken(s));
    const dev = await hire(s, "dev-ada");
    expect((await call(s, "PUT", `/api/vault/${e.id}/grants`, { agentIds: [dev.id] })).status).toBe(200);
    const r = await run(s, dev, [{ name: "vault_list", args: {} }, { name: "vault_get", args: { service: "gh-read" } }]);
    expect(r[0]).toMatchObject({ ok: true });
    expect(JSON.parse(r[0]!.out)).toEqual({ entries: [] });
    expect(r[1]).toMatchObject({ ok: false });
    expect(JSON.stringify(r)).not.toContain(TOKEN);
  });

  it("not in a tainted turn: after a web read, the same agent's git gets nothing", async () => {
    const s = await ownerSession(srv.url, dir, true);
    const e = await j(await createToken(s));
    const dev = await hire(s, "dev-web", { web: true });
    expect((await call(s, "PUT", `/api/vault/${e.id}/grants`, { agentIds: [dev.id] })).status).toBe(200);
    const r = await run(s, dev, [{ name: "WebFetch", args: { url: "https://docs.example/" } }, { name: "git_credential", args: { host: "github.com" } }]);
    expect(r[1]).toEqual({ name: "git_credential", ok: false, out: "no credential: tainted" });
    const rows = (await j(await call(s, "GET", "/api/audit?kind=codehost.use"))).entries as any[];
    expect(rows.map((x) => x.detail)).toContain("github.com refused tainted");
  });
});
