import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openSqliteStore } from "../../src/adapters/sqlite-store.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { createAgentContainers } from "../../src/domain/agent-containers.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { accountCredentialName, DEFAULT_ACCOUNT_ID } from "../../src/domain/provider-accounts.js";
import { ownerSession } from "../../test-support/browser-auth.js";

// #474: several accounts per provider; an agent picks one.

let dir = ""; let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); });

describe("provider accounts: store", () => {
  it("Default is seeded once; labels are unique per provider, case-insensitively; rename and remove", () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-acct-"));
    const store = openSqliteStore(dir, { now: () => new Date() }, "w");
    store.ensureDefaultAccount("claude", "oauth"); store.ensureDefaultAccount("claude", "key");
    expect(store.providerAccounts("claude").map((a) => [a.id, a.label, a.kind])).toEqual([["default", "Default", "oauth"]]);
    const work = store.addProviderAccount("claude", "Work", "oauth");
    expect(work.ok).toBe(true);
    expect(store.addProviderAccount("claude", "work", "oauth")).toEqual({ ok: false, code: "label_taken" });
    expect(store.addProviderAccount("openai", "Work", "key").ok).toBe(true); // another provider, no clash
    if (!work.ok) return;
    expect(store.renameProviderAccount("claude", work.account.id, "Default")).toMatchObject({ ok: false, code: "label_taken" });
    expect(store.renameProviderAccount("claude", "nope", "x")).toMatchObject({ ok: false, code: "account_unknown" });
    expect(store.renameProviderAccount("claude", work.account.id, "Work")).toMatchObject({ ok: true }); // its own label is no clash
    expect(store.renameProviderAccount("claude", work.account.id, "Home")).toMatchObject({ ok: true });
    store.removeProviderAccount("claude", work.account.id);
    expect(store.providerAccount("claude", work.account.id)).toBeUndefined();
  });

  it("an agent defaults to the Default account and can be pointed at another", () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-acct-"));
    const store = openSqliteStore(dir, { now: () => new Date() }, "w");
    const a = store.createAgent({ name: "Ada", providerId: "claude", model: "opus" } as never);
    expect(a.providerAccountId).toBe("default");
    store.setProviderAccount(a.id, "abc");
    expect(store.agentsOnAccount("claude", "abc").map((x) => x.id)).toEqual([a.id]);
    expect(store.agentsOnAccount("claude", "default")).toEqual([]);
  });
});

describe("provider accounts: credential names", () => {
  it("Default keeps the legacy name; others are provider--id", () => {
    expect(accountCredentialName("claude", DEFAULT_ACCOUNT_ID)).toBe("claude");
    expect(accountCredentialName("claude", "a1b2")).toBe("claude--a1b2");
  });
});

describe("provider accounts over HTTP", () => {
  async function boot() {
    dir = mkdtempSync(join(tmpdir(), "orcie-acct-"));
    const providers = createProviderRegistry();
    providers.register(new FakeProvider("claude")); providers.register(new FakeProvider("openai"));
    const credentials = openFileCredentials(dir, "default");
    for (const p of ["claude", "openai"]) credentials.put("provider", p, "test-login-not-a-secret");
    const containers = createAgentContainers({ runtime: new FakeRuntime(), credentials, image: "orcie-agent:1", images: { openai: "orcie-codex:1" }, dataDir: dir });
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, containers, hrProviderId: "claude" });
    const { cookie, csrf } = await ownerSession(srv.url, dir, false);
    const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { call };
  }
  const code = async (r: Response) => [r.status, ((await r.json()) as { code?: string }).code];

  it("lists Default; renames it; refuses a bad or unknown rename; a hire picks Default and refuses a foreign account", async () => {
    const { call } = await boot();
    const list = (await (await call("GET", "/api/providers/claude/accounts")).json()) as { accounts: Array<{ id: string; label: string; signedIn: boolean }> };
    expect(list.accounts).toMatchObject([{ id: "default", label: "Default", signedIn: true }]);
    expect((await call("PATCH", "/api/providers/claude/accounts/default", { label: "Main" })).status).toBe(200);
    expect(await code(await call("PATCH", "/api/providers/claude/accounts/default", { label: "x".repeat(61) }))).toEqual([400, "bad_label"]);
    expect(await code(await call("PATCH", "/api/providers/claude/accounts/zzz", { label: "Y" }))).toEqual([404, "account_unknown"]);
    const hired = await (await call("POST", "/api/agents", { name: "Ada", providerId: "claude", model: "opus" })).json() as { id: string; providerAccountId: string };
    expect(hired.providerAccountId).toBe("default");
    expect(await code(await call("POST", "/api/agents", { name: "Bo", providerId: "claude", model: "opus", providerAccountId: "ghost" }))).toEqual([400, "account_not_for_provider"]);
    expect(await code(await call("PUT", `/api/agents/${hired.id}/resources`, { providerAccountId: "ghost" }))).toEqual([400, "account_not_for_provider"]);
  });
});

describe("#474 slice 2: add, switch and sign-out of accounts", () => {
  const TOKEN = (c: string) => `tok-${c.repeat(30)}`;
  async function boot2() {
    dir = mkdtempSync(join(tmpdir(), "orcie-acct2-"));
    const claude = new FakeProvider("claude");
    const providers = createProviderRegistry(); providers.register(claude);
    const credentials = openFileCredentials(dir, "default");
    credentials.put("provider", "claude", TOKEN("d"));
    const runtime = new FakeRuntime();
    const containers = createAgentContainers({ runtime, credentials, image: "orcie-agent:1", dataDir: dir });
    const keys = { remove: () => credentials.remove("provider", "claude"), kind: () => undefined, paste: (t: string) => credentials.put("provider", "claude", t), check: (t: string) => t.trim() || undefined };
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, containers, credentials, hrProviderId: "claude", providerKeys: { claude: keys } });
    const { cookie, csrf } = await ownerSession(srv.url, dir, false);
    const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const add = async (label: string, c: string) => { const r = await call("PUT", "/api/providers/claude", { label, token: TOKEN(c) }); return { r, id: r.status === 200 ? ((await r.json()) as { accountId: string }).accountId : "" }; };
    const audit = async (kind: string) => ((await (await call("GET", `/api/audit?kind=${kind}`)).json()) as { entries: Array<{ detail: string; agentId?: string }> }).entries;
    return { call, add, audit, runtime, credentials, claude };
  }
  const code = async (r: Response) => [r.status, ((await r.json()) as { code?: string }).code];

  it("adding with a label makes a new account with its own credential, audits it, and refuses a taken or bad label", async () => {
    const { call, add, audit, credentials } = await boot2();
    const w = await add("Work", "w");
    expect(w.r.status).toBe(200);
    expect(credentials.get("provider", accountCredentialName("claude", w.id))).toBe(TOKEN("w"));
    expect(credentials.get("provider", "claude")).toBe(TOKEN("d")); // Default untouched
    expect((await audit("provider.account_added")).map((e) => e.detail)).toEqual([`claude ${w.id} Work`]);
    expect(await code((await add("work", "x")).r)).toEqual([409, "label_taken"]);
    expect(await code((await add("", "x")).r)).toEqual([400, "bad_label"]);
    expect(await code((await add("y".repeat(61), "x")).r)).toEqual([400, "bad_label"]);
    const list = (await (await call("GET", "/api/providers/claude/accounts")).json()) as { accounts: Array<{ id: string; label: string; signedIn: boolean }> };
    expect(list.accounts.map((a) => [a.label, a.signedIn])).toEqual([["Default", true], ["Work", true]]);
  });

  it("switches an agent between two non-default accounts, and rolls back when the container won't start", async () => {
    const { call, add, audit, runtime } = await boot2();
    const a = await add("Work", "w"), b = await add("Home", "h");
    const ada = (await (await call("POST", "/api/agents", { name: "Ada", providerId: "claude", model: "opus", providerAccountId: a.id })).json()) as { id: string };
    const now = async () => ((await (await call("GET", "/api/agents")).json()) as { agents: Array<{ id: string; providerAccountId: string }> }).agents.find((x) => x.id === ada.id)!;
    expect((await now()).providerAccountId).toBe(a.id);
    expect((await call("PUT", `/api/agents/${ada.id}/resources`, { providerAccountId: b.id })).status).toBe(202);
    await srv!.idle();
    expect((await now()).providerAccountId).toBe(b.id);
    expect((await audit("agent.account_changed")).map((e) => e.detail)).toEqual([`claude ${a.id} -> claude ${b.id}`]);

    const ensure = runtime.ensure.bind(runtime);
    runtime.ensure = async () => { throw new Error("no container"); };
    expect((await call("PUT", `/api/agents/${ada.id}/resources`, { providerAccountId: a.id })).status).toBe(202);
    await srv!.idle();
    expect((await now()).providerAccountId).toBe(b.id); // rolled back
    expect((await audit("agent.account_changed")).length).toBe(1);
    runtime.ensure = ensure;
  });

  it("signing out an account in use refuses that agent's turns and never reassigns it", async () => {
    const { call, add } = await boot2();
    const a = await add("Work", "w");
    const ada = (await (await call("POST", "/api/agents", { name: "Ada", providerId: "claude", model: "opus", providerAccountId: a.id })).json()) as { id: string };
    expect((await call("DELETE", `/api/providers/claude/accounts/${a.id}`)).status).toBe(204);
    const ag = ((await (await call("GET", "/api/agents")).json()) as { agents: Array<{ id: string; providerAccountId: string; status: string }> }).agents.find((x) => x.id === ada.id)!;
    expect(ag.providerAccountId).toBe(a.id);
    expect(ag.status).toBe("provider_signed_out");
    const list = (await (await call("GET", "/api/providers/claude/accounts")).json()) as { accounts: Array<{ id: string; signedIn: boolean }> };
    expect(list.accounts.find((x) => x.id === a.id)?.signedIn).toBe(false);
  });
});

describe("#474: unfinished add-account sign-ins leave no account behind", () => {
  async function bootFlow(ttl: number, seed?: (dir: string) => void) {
    dir = mkdtempSync(join(tmpdir(), "orcie-acct3-"));
    seed?.(dir);
    const providers = createProviderRegistry(); providers.register(new FakeProvider("claude"));
    const credentials = openFileCredentials(dir, "default");
    credentials.put("provider", "claude", "test-login-not-a-secret");
    const containers = createAgentContainers({ runtime: new FakeRuntime(), credentials, image: "orcie-agent:1", dataDir: dir });
    const keys = { remove: () => undefined, kind: () => undefined, codeSignIns: () => ({ start: () => ({ url: "https://example.test/x" }), complete: async () => ({ ok: false as const, code: "bad" }), cancel: () => true }) };
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, containers, credentials, hrProviderId: "claude", providerKeys: { claude: keys as never }, accountFlowTtlMs: ttl });
    const { cookie, csrf } = await ownerSession(srv.url, dir, false);
    const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const labels = async () => ((await (await call("GET", "/api/providers/claude/accounts")).json()) as { accounts: Array<{ label: string }> }).accounts.map((a) => a.label);
    return { call, labels };
  }

  it("a pending sign-in that nobody finishes is dropped with its account after the TTL", async () => {
    const { call, labels } = await bootFlow(200);
    expect((await call("POST", "/api/providers/claude/signin", { label: "Work" })).status).toBe(200);
    expect(await labels()).toEqual(["Default", "Work"]);
    await new Promise((r) => setTimeout(r, 500));
    expect(await labels()).toEqual(["Default"]);
  });

  it("on startup, an account with no credential and no agent is removed; one with a credential stays", async () => {
    let kept = "", gone = "";
    const { labels } = await bootFlow(60_000, (d) => {
      const s = openSqliteStore(d, { now: () => new Date() }, "default");
      const g = s.addProviderAccount("claude", "Gone", "oauth"), k = s.addProviderAccount("claude", "Kept", "oauth");
      if (g.ok) gone = g.account.id; if (k.ok) kept = k.account.id;
      openFileCredentials(d, "default").put("provider", accountCredentialName("claude", kept), "test-login-not-a-secret");
      s.close?.();
    });
    expect(gone).not.toBe("");
    expect(await labels()).toEqual(["Default", "Kept"]);
  });

  it("on stop, a pending sign-in's account is removed", async () => {
    const { call } = await bootFlow(60_000);
    await call("POST", "/api/providers/claude/signin", { label: "Work" });
    await srv!.stop(); srv = undefined;
    const s = openSqliteStore(dir, { now: () => new Date() }, "default");
    expect(s.providerAccounts("claude").map((a) => a.label)).not.toContain("Work");
    s.close?.();
  });
});
