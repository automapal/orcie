import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openSqliteStore } from "../src/adapters/sqlite-store.js";
import { startServer, type RunningServer } from "../src/adapters/http/server.js";
import { FakeProvider } from "../src/adapters/fake-provider.js";
import { FakeRuntime } from "../src/adapters/fake-runtime.js";
import { openFileCredentials } from "../src/adapters/file-credentials.js";
import { createAgentContainers } from "../src/domain/agent-containers.js";
import { createProviderRegistry } from "../src/domain/provider-registry.js";
import { accountCredentialName, DEFAULT_ACCOUNT_ID } from "../src/domain/provider-accounts.js";
import { ownerSession } from "./browser-auth.js";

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
