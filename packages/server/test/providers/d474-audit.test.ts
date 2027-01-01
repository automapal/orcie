/**
 * #474 acceptance audit (server part) [automapal-orcie-be-3]. One numbered test per criterion of the issue's Contract and Server
 * sections; the Web (fe) section is out of scope here. Gaps are `it.fails` with the reason above them, and each has a pin that
 * goes red when the fix lands (then flip the `it.fails`, drop the pin).
 *
 * Gaps found on main 8829bf02f: none left.
 *  - "each one shows in Needs-you" (5b): fixed by Q89 [automapal-orcie-be-3]: an agent whose account is signed out gets one open
 *    server card (agent "platform", detail.kind "provider_signed_out") in GET /api/requests, closed once it can run again.
 * Noted, not counted as a gap: the web add-account flows (code and device) write into a per-account scoped store; the terminal
 *  `claude setup-token` sign-in (runCliSignIn) still writes only the Default account and sets no per-account CLAUDE_CONFIG_DIR.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { openSqliteStore } from "../../src/adapters/sqlite-store.js";
import { openSqliteUsage } from "../../src/adapters/sqlite-usage.js";
import { openSqliteRequests } from "../../src/adapters/sqlite-requests.js";
import { REQUEST_LIMITS } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { createClaudeProvider } from "../../src/adapters/claude-provider.js";
import { createDeepSeekProvider } from "../../src/adapters/deepseek-provider.js";
import { createOpenRouterProvider } from "../../src/adapters/openrouter-provider.js";
import { createAgentContainers } from "../../src/domain/agent-containers.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { accountCredentialName, accountCredentials } from "../../src/domain/provider-accounts.js";
import type { AiProvider, ContainerSpec } from "../../src/ports.js";
import { ownerSession } from "../../test-support/browser-auth.js";

const repo = join(import.meta.dirname, "../../../..");
const src = (p: string) => readFileSync(join(repo, p), "utf8");

let dir = ""; let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

let seq = 0;
const TOKEN = (c: string) => `tok-${c.repeat(30)}`;
async function boot(extraKeys: Record<string, unknown> = {}) {
  dir = mkdtempSync(join(tmpdir(), "orcie-d474-"));
  const claude = new FakeProvider("claude");
  const providers = createProviderRegistry(); providers.register(claude);
  const credentials = openFileCredentials(dir, "default");
  credentials.put("provider", "claude", TOKEN("d"));
  const runtime = new FakeRuntime();
  const containers = createAgentContainers({ runtime, credentials, image: "orcie-agent:1", dataDir: dir });
  const keys = { remove: () => credentials.remove("provider", "claude"), kind: () => undefined, paste: (t: string) => credentials.put("provider", "claude", t), check: (t: string) => t.trim() || undefined, ...extraKeys };
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, containers, credentials, hrProviderId: "claude", providerKeys: { claude: keys as never } });
  const { cookie, csrf } = await ownerSession(srv.url, dir, false);
  const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const add = async (label: string, c: string) => { const r = await call("PUT", "/api/providers/claude", { label, token: TOKEN(c) }); expect(r.status).toBe(200); return ((await r.json()) as { accountId: string }).accountId; };
  const audit = async (kind: string) => ((await (await call("GET", `/api/audit?kind=${kind}`)).json()) as { entries: Array<{ detail: string; agentId?: string }> }).entries;
  const hire = async (name: string, providerAccountId?: string) => call("POST", "/api/agents", { name, providerId: "claude", model: "opus", ...(providerAccountId ? { providerAccountId } : {}) });
  const agent = async (id: string) => ((await (await call("GET", "/api/agents")).json()) as { agents: Array<{ id: string; providerAccountId: string; status: string }> }).agents.find((x) => x.id === id)!;
  const dm = async (agentId: string, text: string) => { const r = await call("POST", `/api/conversations/dm-${agentId}/messages`, { text, clientMessageId: `c${++seq}` }); expect(r.status).toBe(201); };
  return { call, add, audit, hire, agent, dm, credentials, runtime, claude };
}
const code = async (r: Response) => [r.status, ((await r.json()) as { code?: string }).code];

// A container turn that makes one model call, so the proxy's upstream request (URL and auth headers) can be read.
const spec: ContainerSpec = { agentId: "alice", image: "orcie-agent:1", storageDir: "/srv/a", env: {}, cpus: 1, memoryMb: 512, servicePort: 7000 };
const enc = new TextEncoder();
const UP = "http://upstream.test";
async function turnRig(make: (o: { runtime: FakeRuntime; credentials: ReturnType<typeof openFileCredentials>; fetch: typeof fetch }) => AiProvider, model: string, bodyModel: string) {
  dir = mkdtempSync(join(tmpdir(), "orcie-d474t-"));
  const credentials = openFileCredentials(dir, "default");
  const runtime = new FakeRuntime(); await runtime.ensure(spec);
  const upstream: Array<{ url: string; headers: Record<string, string> }> = [];
  let body = "", answered: (() => void) | undefined;
  const id = "0123456789abcdef01234567";
  const doFetch = (async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    if (url.startsWith(UP)) {
      upstream.push({ url, headers: Object.fromEntries(new Headers(init?.headers).entries()) });
      return new Response(JSON.stringify({ id: "m", type: "message", role: "assistant", content: [{ type: "text", text: "ok" }], model: bodyModel, usage: { input_tokens: 1, output_tokens: 1 } }), { headers: { "content-type": "application/json" } });
    }
    if (u.pathname === "/turn") return new Response(new ReadableStream({ async start(c) {
      c.enqueue(enc.encode(JSON.stringify({ type: "session", id: "sess-1" }) + "\n"));
      body = JSON.stringify({ model: bodyModel, max_tokens: 10, messages: [{ role: "user", content: "hi" }] });
      const done = new Promise<void>((r) => { answered = r; });
      c.enqueue(enc.encode(JSON.stringify({ type: "model_request", id, provider: "anthropic", method: "POST", path: "/v1/messages", headers: { "content-type": "application/json" }, length: body.length }) + "\n"));
      await done;
      c.enqueue(enc.encode(JSON.stringify({ type: "text", text: "done" }) + "\n")); c.close();
    } }));
    if (u.pathname.startsWith("/modelbody/")) return new Response(body);
    if (u.pathname.startsWith("/modelresponse/")) { if (init?.body && typeof init.body !== "string") await new Response(init.body as BodyInit).text(); answered?.(); return new Response("{}"); }
    throw new Error(`unexpected call ${url}`);
  }) as unknown as typeof fetch;
  const provider = make({ runtime, credentials, fetch: doFetch });
  const run = async () => { const out: unknown[] = []; for await (const e of provider.runTurn({ agentId: "alice", sessionRef: undefined, prompt: "hi", model })) out.push(e); return out; };
  return { run, upstream, credentials };
}
const common = (o: { runtime: FakeRuntime; credentials: ReturnType<typeof openFileCredentials>; fetch: typeof fetch }) => ({
  runtime: o.runtime, credentials: o.credentials, fetch: o.fetch, modelUpstream: UP,
  agentToken: (id: string) => (id === "alice" ? "agent-token-1234567890" : undefined), accountOf: (id: string) => (id === "alice" ? "acct1" : undefined),
});

describe("#474 acceptance audit (server)", () => {
  it("1. an account is {id, providerId, label, signedIn, kind, addedAt}; GET lists, PATCH renames, DELETE signs out and audits", async () => {
    const { call, add, audit } = await boot();
    const w = await add("Work Claude", "w");
    const list = (await (await call("GET", "/api/providers/claude/accounts")).json()) as { accounts: Array<Record<string, unknown>> };
    const row = list.accounts.find((a) => a["id"] === w)!;
    expect(Object.keys(row).sort()).toEqual(["addedAt", "id", "kind", "label", "providerId", "signedIn"]);
    expect(row).toMatchObject({ providerId: "claude", label: "Work Claude", signedIn: true });
    expect(["oauth", "key"]).toContain(row["kind"]);
    expect(Number.isNaN(Date.parse(String(row["addedAt"])))).toBe(false);
    expect((await call("PATCH", `/api/providers/claude/accounts/${w}`, { label: "Home" })).status).toBe(200);
    expect(await code(await call("PATCH", `/api/providers/claude/accounts/${w}`, { label: "default" }))).toEqual([409, "label_taken"]);
    expect((await call("DELETE", `/api/providers/claude/accounts/${w}`)).status).toBe(204);
    expect((await audit("provider.account_removed")).map((e) => e.detail)).toEqual([`claude ${w}`]);
    const after = (await (await call("GET", "/api/providers/claude/accounts")).json()) as { accounts: Array<{ id: string }> };
    expect(after.accounts.map((a) => a.id)).toEqual(["default"]); // nobody used it: forgotten
  });

  it("2. adding runs the sign-in flow with {label}: a new account whose tokens land in its own credential, Default untouched", async () => {
    const codeSignIns = (scoped?: ReturnType<typeof openFileCredentials>) => {
      return { start: () => ({ url: "https://example.test/x" }), complete: async () => { (scoped ?? creds()).put("provider", "claude", TOKEN("s")); return { ok: true as const }; }, cancel: () => true };
    };
    let creds = () => { throw new Error("unscoped"); };
    const { call, credentials, audit } = await boot({ codeSignIns });
    creds = () => credentials as never;
    const s = await call("POST", "/api/providers/claude/signin", { label: "Second" });
    expect(s.status).toBe(200);
    const { accountId } = (await s.json()) as { accountId: string };
    expect((await call("PUT", "/api/providers/claude/signin", { code: "abc" })).status).toBeLessThan(300);
    expect(credentials.get("provider", accountCredentialName("claude", accountId))).toBe(TOKEN("s"));
    expect(credentials.get("provider", "claude")).toBe(TOKEN("d"));
    expect((await audit("provider.account_added")).map((e) => e.detail)).toEqual([`claude ${accountId} Second`]);
  });

  it("3. hire and PUT resources take providerAccountId: foreign is account_not_for_provider, signed out is provider_not_signed_in", async () => {
    const { call, add, hire, agent } = await boot();
    const w = await add("Work", "w");
    const ada = (await (await hire("Ada", w)).json()) as { id: string; providerAccountId: string };
    expect(ada.providerAccountId).toBe(w);
    expect((await agent(ada.id)).providerAccountId).toBe(w);
    expect(await code(await hire("Bo", "ghost"))).toEqual([400, "account_not_for_provider"]);
    expect((await call("DELETE", `/api/providers/claude/accounts/${w}`)).status).toBe(204); // kept: Ada is on it
    expect(await code(await hire("Cy", w))).toEqual([400, "provider_not_signed_in"]);
    const bo = (await (await hire("Bo")).json()) as { id: string; providerAccountId: string };
    expect(bo.providerAccountId).toBe("default");
    expect(await code(await call("PUT", `/api/agents/${bo.id}/resources`, { providerAccountId: w }))).toEqual([400, "provider_not_signed_in"]);
  });

  it("4. existing installs: an agents table without the column reads every agent as Default", () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-d474m-"));
    let s = openSqliteStore(dir, { now: () => new Date() }, "w");
    const a = s.createAgent({ name: "Ada", providerId: "claude", model: "opus" } as never);
    s.close?.();
    const db = new DatabaseSync(join(dir, "orcie.db"));
    db.exec("ALTER TABLE agents DROP COLUMN provider_account_id");
    db.close();
    s = openSqliteStore(dir, { now: () => new Date() }, "w");
    expect(s.agent(a.id)?.providerAccountId).toBe("default");
    s.ensureDefaultAccount("claude", "oauth");
    expect(s.providerAccounts("claude").map((x) => [x.id, x.label])).toEqual([["default", "Default"]]);
    s.close?.();
  });

  it("5. signing out an account in use refuses its agent's turns with a notice and never moves the agent", async () => {
    const { call, add, hire, agent, dm, claude } = await boot();
    const w = await add("Work", "w");
    const ada = (await (await hire("Ada", w)).json()) as { id: string };
    expect((await call("DELETE", `/api/providers/claude/accounts/${w}`)).status).toBe(204);
    const before = claude.turns.length;
    await dm(ada.id, "hello");
    await srv!.idle();
    expect(claude.turns.slice(before).filter((t) => t.agentId === ada.id)).toEqual([]);
    const msgs = (await (await call("GET", `/api/conversations/dm-${ada.id}/messages`)).json()) as { messages: Array<{ text?: string; noticeKind?: string }> };
    expect(JSON.stringify(msgs)).toContain("provider_signed_out");
    expect(await agent(ada.id)).toMatchObject({ providerAccountId: w, status: "provider_signed_out" });
  });

  type Card = { id: number; agentId: string; kind: string; state: string; detail?: Record<string, unknown> };
  const cards = async (call: Awaited<ReturnType<typeof boot>>["call"], state = "open") => {
    const r = (await (await call("GET", `/api/requests?state=${state}`)).json()) as { requests: Card[]; openCount: number };
    return { ...r, out: r.requests.filter((x) => x.agentId === "platform" && x.detail?.["kind"] === "provider_signed_out") };
  };

  it("5b. an agent on a signed-out account shows in Needs-you (GET /api/requests)", async () => {
    const { call, add, hire } = await boot();
    const w = await add("Work", "w");
    const ada = (await (await hire("Ada", w)).json()) as { id: string };
    await call("DELETE", `/api/providers/claude/accounts/${w}`);
    const r = (await (await call("GET", "/api/requests")).json()) as { requests: unknown[] };
    expect(JSON.stringify(r.requests)).toContain(ada.id);
  });

  // [automapal-orcie-be-3] Q89: one card per agent, kind input (counts on the bell), never doubled by later checks.
  it("5b. the card: one per agent, open, on the bell, with the agent and account in detail; a later check doesn't double it", async () => {
    const { call, add, hire } = await boot();
    const w = await add("Work", "w"), x = await add("Spare", "x");
    const ada = (await (await hire("Ada", w)).json()) as { id: string };
    const bo = (await (await hire("Bo", w)).json()) as { id: string };
    const cy = (await (await hire("Cy")).json()) as { id: string }; // Default, still signed in
    expect((await cards(call)).out).toEqual([]);
    await call("DELETE", `/api/providers/claude/accounts/${w}`);
    const one = await cards(call);
    expect(one.out.map((c) => c.detail).sort((p, q) => String(p?.["agentId"]).localeCompare(String(q?.["agentId"])))).toEqual(
      [ada.id, bo.id].sort().map((agentId) => ({ kind: "provider_signed_out", agentId, providerId: "claude", accountId: w })));
    expect(one.out.every((c) => c.kind === "input" && c.state === "open")).toBe(true);
    expect(one.openCount).toBeGreaterThanOrEqual(2);
    expect(one.out.map((c) => c.agentId === "platform" && c.detail?.["agentId"])).not.toContain(cy.id);
    await call("DELETE", `/api/providers/claude/accounts/${x}`); // another provider check
    expect((await cards(call)).out.map((c) => c.id).sort()).toEqual(one.out.map((c) => c.id).sort());
  });

  it("5b. the card closes (dismissed) once the agent can run again: moved to a signed-in account, or laid off", async () => {
    const { call, add, hire } = await boot();
    const w = await add("Work", "w"), h = await add("Home", "h"), x = await add("Spare", "x");
    const ada = (await (await hire("Ada", w)).json()) as { id: string };
    const bo = (await (await hire("Bo", w)).json()) as { id: string };
    await srv!.idle();
    await call("DELETE", `/api/providers/claude/accounts/${w}`);
    expect((await cards(call)).out).toHaveLength(2);
    expect((await call("PUT", `/api/agents/${ada.id}/resources`, { providerAccountId: h })).status).toBe(202);
    await srv!.idle();
    expect((await call("POST", `/api/agents/${bo.id}/layoff`, { confirm: "Bo" })).status).toBeLessThan(300);
    await srv!.idle();
    await call("DELETE", `/api/providers/claude/accounts/${x}`); // a provider check
    expect((await cards(call)).out).toEqual([]);
    expect((await cards(call, "history")).out.map((c) => [c.detail?.["agentId"], c.state]).sort()).toEqual([[ada.id, "dismissed"], [bo.id, "dismissed"]].sort());
  });

  // [automapal-orcie-be-3] #2008 review: cards left open before a restart are picked up again, so one whose agent got back in
  // while the server was down closes on the first check, and one still signed out is reused, not doubled.
  it("5b. after a restart: a card whose agent got back in while down closes; one still out is kept, not doubled", async () => {
    const { call, add, hire, credentials } = await boot();
    const w = await add("Work", "w"), h = await add("Home", "h");
    const ada = (await (await hire("Ada", w)).json()) as { id: string };
    const bo = (await (await hire("Bo", h)).json()) as { id: string };
    await srv!.idle();
    const keyW = credentials.get("provider", accountCredentialName("claude", w))!;
    credentials.remove("provider", accountCredentialName("claude", w));
    credentials.remove("provider", accountCredentialName("claude", h));
    await call("PUT", "/api/providers/claude", { label: "Spare", token: TOKEN("x") }); // a provider check
    const before = (await cards(call)).out;
    expect(before.map((c) => c.detail?.["agentId"]).sort()).toEqual([ada.id, bo.id].sort());
    await srv!.stop(); srv = undefined;
    credentials.put("provider", accountCredentialName("claude", w), keyW); // Ada's account is back while the server is down
    const claude = new FakeProvider("claude");
    const providers = createProviderRegistry(); providers.register(claude);
    const containers = createAgentContainers({ runtime: new FakeRuntime(), credentials, image: "orcie-agent:1", dataDir: dir });
    const keys = { remove: () => credentials.remove("provider", "claude"), kind: () => undefined, paste: (t: string) => credentials.put("provider", "claude", t), check: (t: string) => t.trim() || undefined };
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, containers, credentials, hrProviderId: "claude", providerKeys: { claude: keys as never } });
    const { cookie, csrf } = await ownerSession(srv.url, dir, false);
    const call2 = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    await call2("PUT", "/api/providers/claude", { label: "Spare2", token: TOKEN("y") }); // a provider check
    const after = await cards(call2);
    expect(after.out.map((c) => [c.id, c.detail?.["agentId"]])).toEqual(before.filter((c) => c.detail?.["agentId"] === bo.id).map((c) => [c.id, bo.id]));
    expect((await cards(call2, "history")).out.map((c) => [c.detail?.["agentId"], c.state])).toEqual([[ada.id, "dismissed"]]);
  });

  it("5b. the server's open cards skip the per-agent limits (more than 10 signed-out agents each get one); agents keep theirs", () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-d474r-"));
    const rq = openSqliteRequests(dir, "w"), now = new Date();
    const ask = (agent: string, i: number) => rq.ask(agent, "dm", { kind: "input", urgency: "high", title: `t${i}` }, false, now);
    for (let i = 0; i < REQUEST_LIMITS.asksPerHour + 2; i++) expect(ask("platform", i)).toMatchObject({ existing: false });
    for (let i = 0; i < REQUEST_LIMITS.openPerAgent; i++) expect(ask("ada", i)).toMatchObject({ existing: false });
    expect(ask("ada", 99)).toMatchObject({ refused: "limit" });
    expect(ask("platform", 0)).toMatchObject({ existing: true }); // same title: still the one card
    rq.close();
  });

  it("6a. claude: the proxy sends the agent's account key upstream, not Default's", async () => {
    const rig = await turnRig((o) => createClaudeProvider(common(o) as never), "sonnet", "claude-sonnet-5-5");
    const key1 = `sk-ant-api03-${"a".repeat(80)}`, key0 = `sk-ant-api03-${"z".repeat(80)}`;
    rig.credentials.put("provider", "claude", key0);
    accountCredentials(rig.credentials, "acct1").put("provider", "claude", key1);
    await rig.run();
    expect(rig.upstream.map((u) => [u.url, u.headers["x-api-key"]])).toEqual([[`${UP}/v1/messages`, key1]]);
  });

  it("6b. deepseek: the agent's account key is the upstream bearer", async () => {
    const rig = await turnRig((o) => createDeepSeekProvider(common(o) as never), "deepseek-chat", "deepseek-chat");
    const key1 = `sk-${"a".repeat(32)}`;
    rig.credentials.put("provider", "deepseek", `sk-${"z".repeat(32)}`);
    accountCredentials(rig.credentials, "acct1").put("provider", "deepseek", key1);
    await rig.run();
    expect(rig.upstream.map((u) => [u.url, u.headers["authorization"]])).toEqual([[`${UP}/v1/messages`, `Bearer ${key1}`]]);
  });

  it("6c. openrouter: the agent's account key is the upstream bearer", async () => {
    const rig = await turnRig((o) => createOpenRouterProvider(common(o) as never), "anthropic/claude-sonnet-4", "anthropic/claude-sonnet-4");
    const key1 = `sk-or-v1-${"a".repeat(40)}`;
    rig.credentials.put("provider", "openrouter", `sk-or-v1-${"z".repeat(40)}`);
    accountCredentials(rig.credentials, "acct1").put("provider", "openrouter", key1);
    await rig.run();
    expect(rig.upstream.map((u) => [u.url, u.headers["authorization"]])).toEqual([[`${UP}/v1/messages`, `Bearer ${key1}`]]);
  });

  it("6d. openai and gemini read their credential through the agent's account (source)", () => {
    expect(src("packages/server/src/adapters/openai-provider.ts")).toMatch(/freshChatGPTCredential\(accountCredentials\(opts\.credentials, opts\.accountOf\?\.\(input\.agentId\)\)/);
    expect(src("packages/server/src/adapters/gemini-provider.ts")).toMatch(/freshOf\(accountCredentials\(opts\.credentials, opts\.accountOf\?\.\(input\.agentId\)\)\)/);
    expect(src("packages/server/src/domain/agent-containers.ts")).toContain("accountOf: (agentId) => accountFor(agentId)");
  });

  it("7. an account switch is a D100 switch: 202, the container is recreated, agent.account_changed; a failed start rolls back", async () => {
    const { call, add, audit, hire, agent, runtime } = await boot();
    const a = await add("Work", "w"), b = await add("Home", "h");
    const ada = (await (await hire("Ada", a)).json()) as { id: string };
    await srv!.idle();
    let ensures = 0; const ensure = runtime.ensure.bind(runtime);
    runtime.ensure = async (s) => { ensures++; return ensure(s); };
    expect((await call("PUT", `/api/agents/${ada.id}/resources`, { providerAccountId: b }))).toMatchObject({ status: 202 });
    await srv!.idle();
    expect(ensures).toBeGreaterThan(0);
    expect((await agent(ada.id)).providerAccountId).toBe(b);
    expect((await audit("agent.account_changed")).map((e) => [e.agentId, e.detail])).toEqual([[ada.id, `claude ${a} -> claude ${b}`]]);
    runtime.ensure = async () => { throw new Error("no container"); };
    expect((await call("PUT", `/api/agents/${ada.id}/resources`, { providerAccountId: a })).status).toBe(202);
    await srv!.idle();
    expect((await agent(ada.id)).providerAccountId).toBe(b);
    runtime.ensure = ensure;
  });

  it("8. usage rows record the agent's providerAccountId", async () => {
    const { add, hire, dm } = await boot();
    const w = await add("Work", "w");
    const ada = (await (await hire("Ada", w)).json()) as { id: string };
    await dm(ada.id, "hello");
    await srv!.idle();
    const rows = openSqliteUsage(dir, "default").rows("2000-01-01") as Array<{ agentId?: string; providerAccountId?: string }>;
    const mine = rows.filter((r) => r.agentId === ada.id);
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((r) => r.providerAccountId === w)).toBe(true);
  });
});
