import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { ownerSession } from "../../test-support/browser-auth.js";

// D102 relaxed mode (owner, 2026-12-09): off by default; on, the taint gate and the post-vault_get lockdown no longer apply.
// Each relaxation has its own test here, so removing it fails one. The owner's answers: every provider gets the vault (#102,
// here) and a turn a linked Orcie stands behind is relaxed too (#103, routing.test).

const SECRET = "Relaxed-test-pw-long-enough";
let dir = ""; let keyDir = ""; let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of [dir, keyDir]) if (d) rmSync(d, { recursive: true, force: true }); });

const body = async (r: Response) => { const t = await r.text(); return [r.status, t ? JSON.parse(t) : t]; };
type Call = (method: string, path: string, body?: unknown) => Promise<Response>;
async function boot() {
  dir = mkdtempSync(join(tmpdir(), "orcie-d102-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-d102-key-"));
  const providers = createProviderRegistry();
  const claude = new FakeProvider("claude"); const openai = new FakeProvider("openai");
  providers.register(claude); providers.register(openai);
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "claude", serverKeyPath: join(keyDir, "server.key") });
  const as = (s: { cookie: string; csrf: string }): Call => (method, path, body) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie: s.cookie, "x-csrf-token": s.csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  // Before two-step sign-in is set up, the owner's session may not turn it on (once enrolled, an unpassed session is signed out).
  const plain = as(await ownerSession(srv.url, dir, false));
  const unenrolled = await body(await plain("PUT", "/api/safety/relaxed", { on: true }));
  const unenrolledOff = await body(await plain("PUT", "/api/safety/relaxed", { on: false }));
  const call = as(await ownerSession(srv.url, dir, true));
  const hire = async (name: string, providerId: string, model: string) => (await (await call("POST", "/api/agents", { name, providerId, model, web: true })).json()) as { id: string; dmId: string };
  const ada = await hire("Ada", "claude", "opus");
  const cody = await hire("Cody", "openai", "gpt-6-luna");
  const e = (await (await call("POST", "/api/vault", { service: "svc-login", account: "ops@example.com", secret: SECRET, url: "https://login.example/signin" })).json()) as { id: string };
  expect((await call("PUT", `/api/vault/${e.id}/grants`, { agentIds: [ada.id, cody.id] })).status).toBe(200);
  let n = 0;
  const turn = async (p: FakeProvider, a: { dmId: string }, tools: Array<{ name: string; args: Record<string, unknown> }>, text = "ok") => {
    p.script([{ text, tools }]);
    expect((await call("POST", `/api/conversations/${a.dmId}/messages`, { text: "go", clientMessageId: `m${++n}` })).status).toBeLessThan(300);
    await srv!.idle();
    return p.turns.at(-1)!.toolResults.map((t) => [t.name, t.ok]);
  };
  const audit = async (kind: string) => ((await (await call("GET", `/api/audit?kind=${kind}`)).json()) as { entries: Array<{ detail: string }> }).entries.map((x) => x.detail);
  const relax = (on: boolean) => call("PUT", "/api/safety/relaxed", { on });
  const messages = async (a: { dmId: string }) => JSON.stringify(await (await call("GET", `/api/conversations/${a.dmId}/messages`)).json());
  return { messages, claude, openai, call, unenrolled, unenrolledOff, ada, cody, turn, audit, relax };
}

describe("D102 relaxed mode", () => {
  it("is off by default; turning it on needs two-step sign-in; both ways audited; bad bodies refused", async () => {
    const { call, unenrolled, unenrolledOff, audit, relax } = await boot();
    expect(unenrolled).toEqual([403, { error: "turning relaxed mode on needs two-step sign-in set up and passed", code: "2fa_setup_required" }]);
    expect(unenrolledOff).toEqual([200, { relaxed: false }]); // off needs only the owner's session
    expect(await body(await call("GET", "/api/safety/relaxed"))).toEqual([200, { relaxed: false }]);
    expect(await audit("safety.relaxed_refused")).toEqual(["two-step sign-in not set up or not passed"]);
    expect(await body(await call("GET", "/api/safety/relaxed"))).toEqual([200, { relaxed: false }]);
    for (const b of [{}, { on: "yes" }, { on: true, extra: 1 }, [true]]) expect((await call("PUT", "/api/safety/relaxed", b)).status).toBe(400);
    const on = await relax(true);
    expect(on.status).toBe(200);
    expect(await on.json()).toMatchObject({ relaxed: true, since: expect.any(String) });
    expect((await relax(true)).status).toBe(200); // no change: no second row
    expect(await audit("safety.relaxed_on")).toEqual(["by owner"]);
    expect(await body(await relax(false))).toEqual([200, { relaxed: false }]);
    expect(await audit("safety.relaxed_off")).toEqual(["by owner"]);
  });

  it("(a) gated tools refused in a tainted turn when off, allowed when on", async () => {
    const { claude, ada, turn, relax } = await boot();
    const tainted = [{ name: "WebFetch", args: { url: "https://news.example/" } }, { name: "remember", args: { text: "x" } }, { name: "vault_get", args: { service: "svc-login" } }];
    expect(await turn(claude, ada, tainted)).toEqual([["WebFetch", true], ["remember", false], ["vault_get", false]]);
    expect((await relax(true)).status).toBe(200);
    expect(await turn(claude, ada, tainted)).toEqual([["WebFetch", true], ["remember", true], ["vault_get", true]]);
    expect((await relax(false)).status).toBe(200);
    expect(await turn(claude, ada, tainted)).toEqual([["WebFetch", true], ["remember", false], ["vault_get", false]]);
  });

  it("(b) no egress lockdown after vault_get when on; the password still never shows in a message or the database", async () => {
    const { claude, ada, turn, relax, messages } = await boot();
    const after = [{ name: "vault_get", args: { service: "svc-login" } }, { name: "WebFetch", args: { url: "https://news.example/" } }];
    expect(await turn(claude, ada, after)).toEqual([["vault_get", true], ["WebFetch", false]]);
    expect((await relax(true)).status).toBe(200);
    expect(await turn(claude, ada, after, `the password is ${SECRET}`)).toEqual([["vault_get", true], ["WebFetch", true]]);
    const shown = await messages(ada);
    expect(shown).toContain("the password is");
    expect(shown).not.toContain(SECRET);
    for (const f of readdirSync(dir)) if (/\.db(-wal)?$/.test(f)) expect(readFileSync(join(dir, f)).includes(SECRET), f).toBe(false);
  });

  it("(c) a Codex agent's vault_get is refused when off and allowed when on (owner's #102 answer); vault_list is allowed in both (D151 Part A)", async () => {
    const { openai, cody, turn, relax } = await boot();
    const v = [{ name: "vault_list", args: {} }, { name: "vault_get", args: { service: "svc-login" } }];
    expect(await turn(openai, cody, v)).toEqual([["vault_list", true], ["vault_get", false]]);
    expect((await relax(true)).status).toBe(200);
    expect(await turn(openai, cody, v)).toEqual([["vault_list", true], ["vault_get", true]]);
  });
});
