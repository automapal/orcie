// [automapal-orcie-be-4] #1704: several code-host tokens for one host, chosen by the repository path git sends
// (credential.useHttpPath): an entry's path is its GitLab project or group from the server's check, else the owner's repo
// scope (e.g. a GitHub owner); the longest whole-segment prefix wins. Among prefix grants left tied there, or all of them
// with no path, the most specific grant prefix wins (#1264); a tie left is ambiguous, and none matching is no_match. And the owner's per-grant "allow anyway" (allowUnscoped): a personal or classic token for an agent
// with sudo, audited vault.grant_unscoped and "(sudo, unscoped)" at each use; without it D73 stays.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { VaultEntryView } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { CODE_HOST_NAMED_MAX, createCodeHost, pickCodeHost, pickCodeHostEntry } from "../../src/domain/code-host.js";
import type { AgentRow } from "../../src/ports.js";
import { ownerSession } from "../../test-support/browser-auth.js";

const FINE = "github_pat_CanaryPathsFineToken_0123456789";
const FINE2 = "github_pat_CanaryPathsOtherToken_0123456789";
const CLASSIC = "ghp_CanaryPathsClassicToken_0123456789";
const j = (r: Response) => r.json() as Promise<any>;
const AT = "2026-12-25T10:00:00.000Z";
const view = (over: Partial<VaultEntryView>): VaultEntryView => ({ id: "v_aaaaaaaaaaaa", service: "gh", account: "x-access-token", grantedTo: ["dev-ada"], short: false, createdAt: AT, updatedAt: AT, unscopedAgents: [],
  kind: "code_host", host: "github.com", access: "read", grantPrefixes: [], excludePrefixes: [], ...over });
const agent = (over: Partial<AgentRow>): AgentRow => ({ id: "dev-ada", name: "dev-ada", providerId: "claude", model: "m", dmId: "dm-dev-ada", role: "worker", cpus: 1, memoryMb: 512,
  profile: {} as AgentRow["profile"], web: false, browser: false, org: {} as AgentRow["org"], ...over }) as AgentRow;
const ADA = { id: "dev-ada", name: "dev-ada" };

describe("pickCodeHostEntry by repository path (#1704)", () => {
  const acme = view({ id: "v_acme00000000", repoScope: "acme" });
  const app = view({ id: "v_app000000000", repoScope: "acme/app" });
  const other = view({ id: "v_other0000000", repoScope: "other" });
  const any = view({ id: "v_any000000000" });
  it("the longest whole-segment prefix wins", () => {
    expect(pickCodeHostEntry([acme, app, other], ADA, "acme/app")).toBe(app);
    expect(pickCodeHostEntry([acme, app, other], ADA, "acme/app/sub")).toBe(app);
    expect(pickCodeHostEntry([acme, app, other], ADA, "acme/lib")).toBe(acme);
    expect(pickCodeHostEntry([acme, app, other], ADA, "other/x")).toBe(other);
    // "acme/app" is not a prefix of "acme/application": whole segments only.
    expect(pickCodeHostEntry([app, other], ADA, "acme/application")).toBe("no_match");
    expect(pickCodeHostEntry([acme, other], ADA, "acmeco/x")).toBe("no_match");
  });
  it("a tie, or several entries and no path, is ambiguous; one entry needs no path; an entry with no path is the catch-all", () => {
    expect(pickCodeHostEntry([acme, view({ id: "v_acme20000000", repoScope: "ACME" })], ADA, "acme/app")).toBe("ambiguous");
    expect(pickCodeHostEntry([acme, other], ADA)).toBe("ambiguous");
    expect(pickCodeHostEntry([acme], ADA)).toBe(acme);
    expect(pickCodeHostEntry([acme], ADA, "other/x")).toBe("no_match");
    expect(pickCodeHostEntry([acme, any], ADA, "acme/x")).toBe(acme);
    expect(pickCodeHostEntry([acme, any], ADA, "zeta/x")).toBe(any);
    expect(pickCodeHostEntry([any, view({ id: "v_any200000000" })], ADA, "zeta/x")).toBe("ambiguous");
  });
  it("only the best grant level counts; the GitLab checked path comes before the repo scope", () => {
    const byPrefix = view({ id: "v_pre000000000", grantedTo: [], grantPrefixes: ["dev-"], repoScope: "acme/app" });
    expect(pickCodeHostEntry([byPrefix, acme], ADA, "acme/app")).toBe(acme);
    expect(pickCodeHostEntry([byPrefix, view({ id: "v_pre200000000", grantedTo: [], grantPrefixes: ["dev"], repoScope: "other" })], ADA, "acme/app/x")).toBe(byPrefix);
    const gl = view({ id: "v_gl0000000000", checkedPath: "team/app", repoScope: "nothing" });
    expect(pickCodeHostEntry([gl, other], ADA, "team/app")).toBe(gl);
  });
});

describe("#1264: several tokens granted by prefix: the most specific grant prefix breaks a tie, with a path or without [automapal-orcie-be-4]", () => {
  const wide = view({ id: "v_wide00000000", service: "gh-team", grantedTo: [], grantPrefixes: ["dev-"] });
  const narrow = view({ id: "v_narrow000000", service: "gh-ada", grantedTo: [], grantPrefixes: ["other-", " DEV-ADA "] });
  it("with a repository path, the entry whose grant prefix fits the agent's name longest wins", () => {
    expect(pickCodeHostEntry([wide, narrow], ADA, "acme/app")).toBe(narrow);
    expect(pickCodeHostEntry([narrow, wide], ADA, "acme/app")).toBe(narrow);
    // Another agent the narrow prefix doesn't cover gets the wide one only.
    expect(pickCodeHostEntry([wide, narrow], { id: "dev-bo", name: "dev-bo" }, "acme/app")).toBe(wide);
    // The path still comes first: a nearer repo scope beats a more specific prefix.
    const near = view({ ...wide, id: "v_near00000000", repoScope: "acme" });
    expect(pickCodeHostEntry([near, narrow], ADA, "acme/app")).toBe(near);
  });
  it("with no path (gh asks for the host only) the most specific grant prefix wins too; a tie left is ambiguous and named", () => {
    expect(pickCodeHost([wide, narrow], ADA)).toEqual({ entry: narrow });
    expect(pickCodeHost([narrow, wide], ADA)).toEqual({ entry: narrow });
    expect(pickCodeHost([wide, narrow], { id: "dev-bo", name: "dev-bo" })).toEqual({ entry: wide });
    // A repo scope doesn't count without a path: the narrow prefix still wins over a scoped wide entry.
    expect(pickCodeHost([view({ ...wide, id: "v_near00000000", repoScope: "acme" }), narrow], ADA)).toEqual({ entry: narrow });
    const same = view({ id: "v_same00000000", service: "gh-same", grantedTo: [], grantPrefixes: ["dev-ada"] });
    expect(pickCodeHost([wide, narrow, same], ADA)).toEqual({ ambiguous: [narrow, same] });
    // Granted by id: the prefixes don't pick, with no path either.
    const idWide = view({ ...wide, grantedTo: ["dev-ada"] }), idNarrow = view({ ...narrow, grantedTo: ["dev-ada"] });
    expect(pickCodeHost([idWide, idNarrow], ADA)).toEqual({ ambiguous: [idWide, idNarrow] });
  });
  it("prefixes of the same length, and id grants, stay ambiguous", () => {
    const same = view({ id: "v_same00000000", service: "gh-same", grantedTo: [], grantPrefixes: ["dev-ada"] });
    expect(pickCodeHost([narrow, same], ADA, "acme/app")).toEqual({ ambiguous: [narrow, same] });
    // Both granted by id: the prefixes they also carry don't pick.
    const idWide = view({ ...wide, grantedTo: ["dev-ada"] }), idNarrow = view({ ...narrow, grantedTo: ["dev-ada"] });
    expect(pickCodeHost([idWide, idNarrow], ADA, "acme/app")).toEqual({ ambiguous: [idWide, idNarrow] });
    // Only the tie is named: a third entry left behind by the path is not.
    const elsewhere = view({ id: "v_else00000000", service: "gh-else", grantedTo: [], grantPrefixes: ["dev-ada"], repoScope: "other" });
    expect(pickCodeHost([narrow, same, elsewhere], ADA, "acme/app")).toEqual({ ambiguous: [narrow, same] });
  });
  it("credential() names at most CODE_HOST_NAMED_MAX entries, by service name, never an id or a token", () => {
    const many = Array.from({ length: 7 }, (_, i) => view({ id: `v_many0000000${i}`, service: `gh-${7 - i}`, grantedTo: [], grantPrefixes: ["dev-"] }));
    const vault = { codeHostEntries: () => many, secretFor: () => FINE, unscopedAgents: () => [] } as any;
    const ch = createCodeHost({ enabled: true, vault: () => vault, agent: () => agent({}), containerProviders: new Set(["claude"]), agentTainted: () => false, sudo: () => false,
      audit: { record: () => {} } as any, clock: { now: () => new Date(AT) } as any });
    const r = ch.credential({ agentId: "dev-ada", conversationId: "dm-dev-ada", tainted: false }, "github.com", "acme/app");
    expect(r).toEqual({ refused: "ambiguous", entries: ["gh-1", "gh-2", "gh-3", "gh-4", "gh-5"] });
    expect(CODE_HOST_NAMED_MAX).toBe(5);
    expect(JSON.stringify(r)).not.toMatch(/v_many|github_pat/);
  });
});

describe("credential() with a path and allowUnscoped (#1704)", () => {
  const setup = (entries: VaultEntryView[], secrets: Record<string, string>, sudo = false, covered: readonly string[] = ["dev-ada"]) => {
    const rows: string[] = [];
    const vault = { codeHostEntries: (h: string) => (h === "github.com" ? entries : []), secretFor: (id: string) => secrets[id]!, unscopedAgents: () => [...covered] } as any;
    const ch = createCodeHost({ enabled: true, vault: () => vault, agent: () => agent({}), containerProviders: new Set(["claude"]), agentTainted: () => false, sudo: () => sudo,
      audit: { record: (e: any) => { rows.push(e.detail); } } as any, clock: { now: () => new Date(AT) } as any });
    return { ch, rows };
  };
  const ctx = { agentId: "dev-ada", conversationId: "dm-dev-ada", tainted: false };
  it("picks by the path git sent (normalised), audits host/path, refuses a bad path, no_match and ambiguous", () => {
    const a = view({ id: "v_acme00000000", service: "gh-acme", account: "a", repoScope: "acme" }), o = view({ id: "v_other0000000", service: "Gh other", account: "o", repoScope: "other" });
    const { ch, rows } = setup([a, o], { v_acme00000000: FINE, v_other0000000: FINE2 });
    expect(ch.credential(ctx, "github.com", "Acme/App.git")).toEqual({ username: "a", password: FINE });
    expect(ch.credential(ctx, "github.com", "other/x/")).toEqual({ username: "o", password: FINE2 });
    expect(ch.credential(ctx, "github.com", "zeta/x")).toEqual({ refused: "no_match" });
    // #1264: the tied entries are named, by service name, sorted.
    expect(ch.credential(ctx, "github.com")).toEqual({ refused: "ambiguous", entries: ["Gh other", "gh-acme"] });
    expect(ch.credential(ctx, "github.com", "")).toEqual({ refused: "ambiguous", entries: ["Gh other", "gh-acme"] });
    expect(ch.credential(ctx, "github.com", "../etc/passwd")).toEqual({ refused: "bad_path" });
    expect(ch.credential(ctx, "github.com", "a b\nc")).toEqual({ refused: "bad_path" });
    expect(ch.credential(ctx, "github.com", 7)).toEqual({ refused: "bad_path" });
    expect(rows).toEqual(["v_acme00000000 github.com/acme/app given read", "v_other0000000 github.com/other/x given read", "github.com/zeta/x refused no_match",
      "github.com refused ambiguous", "github.com refused ambiguous", "github.com refused bad_path", "github.com refused bad_path", "github.com refused bad_path"]);
  });
  it("a classic token goes to an agent with sudo only with allowUnscoped, audited (sudo, unscoped)", () => {
    const no = setup([view({ id: "v_classic00000" })], { v_classic00000: CLASSIC }, true);
    expect(no.ch.credential(ctx, "github.com")).toEqual({ refused: "token_scope:not_allowed" });
    const yes = setup([view({ id: "v_classic00000", allowUnscoped: true })], { v_classic00000: CLASSIC }, true);
    expect(yes.ch.credential(ctx, "github.com")).toEqual({ username: "x-access-token", password: CLASSIC });
    expect(yes.rows).toEqual(["v_classic00000 github.com given read (sudo, unscoped)"]);
    // Without sudo the flag changes nothing in the audit.
    const plain = setup([view({ id: "v_classic00000", allowUnscoped: true })], { v_classic00000: CLASSIC }, false);
    plain.ch.credential(ctx, "github.com");
    expect(plain.rows).toEqual(["v_classic00000 github.com given read"]);
  });
  it("allow anyway covers only the agents it was confirmed for: another agent with sudo is refused token_scope, audited [automapal-orcie-be-2]", () => {
    const other = setup([view({ id: "v_classic00000", allowUnscoped: true })], { v_classic00000: CLASSIC }, true, ["dev-bob"]);
    expect(other.ch.credential(ctx, "github.com")).toEqual({ refused: "token_scope:not_allowed" });
    expect(other.rows).toEqual(["github.com refused token_scope:not_allowed"]);
    // A vault without the list (an older store) covers no one.
    const rows: string[] = [];
    const old = { codeHostEntries: () => [view({ id: "v_classic00000", allowUnscoped: true })], secretFor: () => CLASSIC } as any;
    const ch = createCodeHost({ enabled: true, vault: () => old, agent: () => agent({}), containerProviders: new Set(["claude"]), agentTainted: () => false, sudo: () => true,
      audit: { record: (e: any) => { rows.push(e.detail); } } as any, clock: { now: () => new Date(AT) } as any });
    expect(ch.credential(ctx, "github.com")).toEqual({ refused: "token_scope:not_allowed" });
  });
});

type S = { cookie: string; csrf: string };
function harness(gitlabFetch?: (u: string, init: RequestInit) => Promise<Response>) {
  const h = {} as { dir: string; keyDir: string; srv: RunningServer };
  beforeEach(async () => {
    h.dir = mkdtempSync(join(tmpdir(), "orcie-chp-")); h.keyDir = mkdtempSync(join(tmpdir(), "orcie-chp-key-"));
    h.srv = await startServer({ port: 0, dataDir: h.dir, testLogin: true, hrProviderId: "fake", serverKeyPath: join(h.keyDir, "server.key"), ...(gitlabFetch ? { gitlabFetch } : {}) });
  });
  afterEach(async () => { await h.srv.stop(); rmSync(h.dir, { recursive: true, force: true }); rmSync(h.keyDir, { recursive: true, force: true }); });
  const call = (s: S, method: string, path: string, body?: unknown) =>
    fetch(`${h.srv.url}${path}`, { method, headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const service = () => readFileSync(join(h.dir, "service-token"), "utf8").trim();
  const control = (path: string, body: unknown) => fetch(`${h.srv.url}${path}`, { method: "POST", headers: { authorization: `Bearer ${service()}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  const turns = async () => (await j(await fetch(`${h.srv.url}/api/test/turns`, { headers: { authorization: `Bearer ${service()}` } }))).turns as any[];
  let n = 0;
  async function gitCredential(s: S, a: { id: string; dmId: string }, host: string, path?: string) {
    const before = (await turns()).at(-1)?.seq ?? 0;
    expect((await control("/api/test/script", { replies: [{ text: "done", tools: [{ name: "git_credential", args: { host, ...(path !== undefined ? { path } : {}) } }] }] })).status).toBe(200);
    expect((await call(s, "POST", `/api/conversations/${a.dmId}/messages`, { text: `go ${++n}`, clientMessageId: `chp-${n}` })).status).toBeLessThan(300);
    await h.srv.idle();
    return (await turns()).find((x) => x.seq > before && x.agentId === a.id).toolResults[0] as { ok: boolean; out: string };
  }
  const hire = async (s: S, name: string, sudo: boolean) => {
    const r = await call(s, "POST", "/api/agents", { name, providerId: "fake" }); expect(r.status).toBe(201);
    const a = await j(r); expect((await call(s, "PUT", `/api/agents/${a.id}/sudo`, { on: sudo })).status).toBe(200); return a;
  };
  const viewOf = async (s: S, id: string) => (await j(await call(s, "GET", "/api/vault"))).entries.find((e: any) => e.id === id);
  const audit = async (s: S, kind: string) => ((await j(await call(s, "GET", `/api/audit?kind=${kind}`))).entries as any[]).map((r) => r.detail as string);
  return { h, call, gitCredential, hire, viewOf, audit, session: () => ownerSession(h.srv.url, h.dir, true) };
}

describe("several GitHub tokens for one agent, by owner (#1704, through the server)", () => {
  const t = harness();
  const create = async (s: S, body: Record<string, unknown>) => t.call(s, "POST", "/api/vault", { kind: "code_host", host: "github.com", secret: FINE, ...body });

  it("two fine-grained tokens with repo scopes: git's path picks one; no path is ambiguous; another owner is no_match", async () => {
    const s = await t.session();
    const acme = await j(await create(s, { service: "gh-acme", account: "bot-acme", repoScope: "Acme" }));
    const other = await j(await create(s, { service: "gh-other", account: "bot-other", secret: FINE2, repoScope: "other/tools" }));
    expect(acme.repoScope).toBe("acme");
    expect(other.repoScope).toBe("other/tools");
    const dev = await t.hire(s, "dev-1", true);
    for (const e of [acme, other]) expect((await t.call(s, "PUT", `/api/vault/${e.id}/grants`, { agentIds: [dev.id] })).status).toBe(200);
    expect(await t.gitCredential(s, dev, "github.com", "acme/app.git")).toEqual({ name: "git_credential", ok: true, out: "credential for bot-acme" });
    expect(await t.gitCredential(s, dev, "github.com", "other/tools")).toEqual({ name: "git_credential", ok: true, out: "credential for bot-other" });
    expect(await t.gitCredential(s, dev, "github.com")).toEqual({ name: "git_credential", ok: false, out: "no credential: ambiguous (gh-acme, gh-other)" });
    expect(await t.gitCredential(s, dev, "github.com", "other/site")).toEqual({ name: "git_credential", ok: false, out: "no credential: no_match" });
    expect(await t.audit(s, "codehost.use")).toEqual(expect.arrayContaining([`${acme.id} github.com/acme/app given read (sudo)`, `${other.id} github.com/other/tools given read (sudo)`,
      "github.com refused ambiguous", "github.com/other/site refused no_match"]));
  });

  it("#1264: two tokens granted by prefix, no repo scopes: the more specific grant wins with git's path and with gh's host-only ask; a tie left names the entries [automapal-orcie-be-4]", async () => {
    const s = await t.session();
    const team = await j(await create(s, { service: "gh-team", account: "bot-team" }));
    const mine = await j(await create(s, { service: "gh-web", account: "bot-web", secret: FINE2 }));
    expect((await t.call(s, "PUT", `/api/vault/${team.id}/grants`, { agentIds: [], grantPrefixes: ["dev-"] })).status).toBe(200);
    expect((await t.call(s, "PUT", `/api/vault/${mine.id}/grants`, { agentIds: [], grantPrefixes: ["dev-web-"] })).status).toBe(200);
    const web = await t.hire(s, "dev-web-1", false), api = await t.hire(s, "dev-api-1", false);
    expect(await t.gitCredential(s, web, "github.com", "acme/app.git")).toEqual({ name: "git_credential", ok: true, out: "credential for bot-web" });
    expect(await t.gitCredential(s, api, "github.com", "acme/app.git")).toEqual({ name: "git_credential", ok: true, out: "credential for bot-team" });
    expect(await t.gitCredential(s, web, "github.com")).toEqual({ name: "git_credential", ok: true, out: "credential for bot-web" });
    expect(await t.gitCredential(s, api, "github.com")).toEqual({ name: "git_credential", ok: true, out: "credential for bot-team" });
    // A second entry granted by a prefix as specific ("DEV-WEB-") ties with gh-web: refused, both named, gh-team not.
    const web2 = await j(await create(s, { service: "gh-web2", account: "bot-web2" }));
    expect((await t.call(s, "PUT", `/api/vault/${web2.id}/grants`, { agentIds: [], grantPrefixes: ["DEV-WEB-"] })).status).toBe(200);
    expect(await t.gitCredential(s, web, "github.com")).toEqual({ name: "git_credential", ok: false, out: "no credential: ambiguous (gh-web, gh-web2)" });
    expect(await t.audit(s, "codehost.use")).toEqual(expect.arrayContaining([`${mine.id} github.com/acme/app given read`, `${team.id} github.com/acme/app given read`,
      `${mine.id} github.com given read`, `${team.id} github.com given read`, "github.com refused ambiguous"]));
  });

  it("the repo scope is checked, only for a code-host entry, and cleared with an empty string", async () => {
    const s = await t.session();
    expect((await create(s, { service: "gh-bad", repoScope: "../etc" })).status).toBe(400);
    expect((await create(s, { service: "gh-bad2", repoScope: "a b" })).status).toBe(400);
    expect((await t.call(s, "POST", "/api/vault", { service: "site", account: "ada", secret: "a-long-password-1", url: "https://login.example/signin", repoScope: "acme" })).status).toBe(400);
    const e = await j(await create(s, { service: "gh-ok", repoScope: "acme/app" }));
    const cleared = await t.call(s, "PATCH", `/api/vault/${e.id}`, { repoScope: "" });
    expect(cleared.status).toBe(200);
    expect((await j(cleared)).repoScope).toBeUndefined();
    expect((await t.viewOf(s, e.id)).repoScope).toBeUndefined();
    expect((await t.call(s, "PATCH", `/api/vault/${e.id}`, { repoScope: "x/../y" })).status).toBe(400);
  });

  it("allow anyway: a classic token to an agent with sudo only with allowUnscoped; audited; cleared by a grant without it or a new secret", async () => {
    const s = await t.session();
    const c = await j(await create(s, { service: "gh-classic", secret: CLASSIC }));
    const root = await t.hire(s, "dev-root", true);
    const put = (body: Record<string, unknown>) => t.call(s, "PUT", `/api/vault/${c.id}/grants`, { agentIds: [root.id], ...body });
    expect(await j(await put({}))).toEqual({ error: "bad_request", code: "token_scope", reason: "not_allowed" });
    const ok = await put({ allowUnscoped: true });
    expect(ok.status).toBe(200);
    expect((await j(ok)).allowUnscoped).toBe(true);
    expect((await t.viewOf(s, c.id)).allowUnscoped).toBe(true);
    expect(await t.gitCredential(s, root, "github.com")).toEqual({ name: "git_credential", ok: true, out: "credential for x-access-token" });
    expect(await t.audit(s, "vault.grant_unscoped")).toEqual([`${c.id} -> ${root.id} covers ${root.id}`]);
    expect(await t.audit(s, "codehost.use")).toContain(`${c.id} github.com given read (sudo, unscoped)`);
    // A grant without the flag clears it (the agent is already granted, so the PUT passes) and use is refused again.
    expect((await put({ allowUnscoped: false })).status).toBe(200);
    expect(await t.audit(s, "vault.grant_scoped")).toEqual([`${c.id} -> ${root.id}`]);
    expect(await t.gitCredential(s, root, "github.com")).toEqual({ name: "git_credential", ok: false, out: "no credential: token_scope:not_allowed" });
    // A new secret clears the owner's "allow anyway": it was for the token they looked at.
    expect((await put({ allowUnscoped: true })).status).toBe(200);
    expect((await t.call(s, "PATCH", `/api/vault/${c.id}`, { secret: "ghp_CanaryPathsClassicToken_9876543210" })).status).toBe(200);
    expect((await t.viewOf(s, c.id)).allowUnscoped).toBeFalsy();
    expect(await t.gitCredential(s, root, "github.com")).toMatchObject({ ok: false, out: "no credential: token_scope:not_allowed" });
    // Never on a sign-in entry.
    const login = await j(await t.call(s, "POST", "/api/vault", { service: "site", account: "ada", secret: "a-long-password-1", url: "https://login.example/signin" }));
    expect((await t.call(s, "PUT", `/api/vault/${login.id}/grants`, { agentIds: [root.id], allowUnscoped: true })).status).toBe(400);
    expect((await t.call(s, "PUT", `/api/vault/${login.id}/grants`, { agentIds: [root.id] })).status).toBe(200);
    expect(JSON.stringify(await t.audit(s, "codehost.use"))).not.toContain("ghp_");
  });
});

const HOST = "git.corp.internal:8443";
const APP = "glpat-CanaryPathsAppBotToken_0123456789";
const LIB = "glpat-CanaryPathsLibBotToken_0123456789";
/** #1264: two project tokens whose scopes are wider than allowed (api), for projects 9 (team/wide) and 10 (team/other). */
const WIDE = "glpat-CanaryPathsWideBotToken_0123456789";
const WIDE2 = "glpat-CanaryPathsWide2BotToken_012345678";
/** A fake GitLab knowing two project tokens, for projects 7 (Team/App) and 8 (team/lib). */
async function fakeGitlab(url: string, init: RequestInit): Promise<Response> {
  const u = new URL(url);
  if (u.host !== HOST) throw new TypeError("fetch failed");
  const tokens: Record<string, number> = { [APP]: 7, [LIB]: 8, [WIDE]: 9, [WIDE2]: 10 };
  const id = tokens[new Headers(init.headers).get("private-token") ?? ""];
  if (id === undefined) return new Response("{}", { status: 401 });
  if (u.pathname === "/api/v4/personal_access_tokens/self") return Response.json({ id: 1, active: true, revoked: false, scopes: id >= 9 ? ["api"] : ["read_repository", "read_api"], user_id: 40 + id, expires_at: null });
  if (u.pathname === "/api/v4/user") return Response.json({ id: 40 + id, username: `project_${id}_bot_a1b2c3`, bot: true });
  if (u.pathname === "/api/v4/projects/7") return Response.json({ id: 7, path_with_namespace: "Team/App" });
  if (u.pathname === "/api/v4/projects/8") return Response.json({ id: 8, path_with_namespace: "team/lib" });
  if (u.pathname === "/api/v4/projects/9") return Response.json({ id: 9, path_with_namespace: "team/wide" });
  if (u.pathname === "/api/v4/projects/10") return Response.json({ id: 10, path_with_namespace: "team/other" });
  return new Response("{}", { status: 404 });
}

describe("several GitLab project tokens for one agent, by the project the check saw (#1704, through the server)", () => {
  const t = harness(fakeGitlab);
  it("each entry shows its project path; git's path picks the token for that project", async () => {
    const s = await t.session();
    const create = async (service: string, secret: string) => j(await t.call(s, "POST", "/api/vault", { kind: "code_host", service, host: HOST, secret, access: "write" }));
    const app = await create("gl-app", APP), lib = await create("gl-lib", LIB);
    const root = await t.hire(s, "dev-root", true);
    for (const e of [app, lib]) expect((await t.call(s, "PUT", `/api/vault/${e.id}/grants`, { agentIds: [root.id] })).status).toBe(200);
    expect((await t.viewOf(s, app.id)).checkedPath).toBe("team/app");
    expect((await t.viewOf(s, lib.id)).checkedPath).toBe("team/lib");
    expect(await t.gitCredential(s, root, HOST, "team/app.git")).toMatchObject({ ok: true, out: "credential for oauth2" });
    expect(await t.gitCredential(s, root, HOST, "team/lib")).toMatchObject({ ok: true });
    expect(await t.gitCredential(s, root, HOST)).toEqual({ name: "git_credential", ok: false, out: "no credential: ambiguous (gl-app, gl-lib)" });
    expect(await t.gitCredential(s, root, HOST, "team/other")).toEqual({ name: "git_credential", ok: false, out: "no credential: no_match" });
    const uses = await t.audit(s, "codehost.use");
    expect(uses).toEqual(expect.arrayContaining([`${app.id} ${HOST}/team/app given write (sudo)`, `${lib.id} ${HOST}/team/lib given write (sudo)`]));
    expect(JSON.stringify(uses)).not.toContain("glpat-");
  });  it("#1264: a token refused only for its scopes still shows its project path, so two such tokens aren't ambiguous", async () => {
    const s = await t.session();
    const create = async (service: string, secret: string) => j(await t.call(s, "POST", "/api/vault", { kind: "code_host", service, host: HOST, secret }));
    const wide = await create("gl-wide", WIDE), other = await create("gl-other", WIDE2);
    const dev = await t.hire(s, "dev-plain", false), root = await t.hire(s, "dev-root2", true);
    for (const e of [wide, other]) expect((await t.call(s, "PUT", `/api/vault/${e.id}/grants`, { agentIds: [dev.id] })).status).toBe(200);
    // With sudo it is still refused for its scopes (D73, #1017).
    const sudoGrant = await t.call(s, "PUT", `/api/vault/${wide.id}/grants`, { agentIds: [dev.id, root.id] });
    expect([sudoGrant.status, (await j(sudoGrant)).reason]).toEqual([400, "scopes"]);
    expect(await t.viewOf(s, wide.id)).toMatchObject({ sudoCheck: "scopes", checkedPath: "team/wide" });
    expect(await t.viewOf(s, other.id)).toMatchObject({ sudoCheck: "scopes", checkedPath: "team/other" });
    // Without sudo the scopes don't matter (D73): the path picks the token; on main both had no path, so this was "ambiguous".
    expect(await t.gitCredential(s, dev, HOST, "team/wide.git")).toMatchObject({ ok: true });
    expect(await t.gitCredential(s, dev, HOST, "team/other")).toMatchObject({ ok: true });
    const uses = await t.audit(s, "codehost.use");
    expect(uses).toEqual(expect.arrayContaining([`${wide.id} ${HOST}/team/wide given read`, `${other.id} ${HOST}/team/other given read`]));
    expect(JSON.stringify(uses)).not.toContain("glpat-");
  });
});
