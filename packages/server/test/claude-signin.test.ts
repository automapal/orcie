// D59 step 1: Claude sign-in by pasted token from the page. PUT / DELETE /api/providers/claude: owner, CSRF and two-step gated;
// the token is checked, stored, never returned, logged or audited, and used on the next turn with no restart.
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CLAUDE_TOKEN_BODY_MAX, CLAUDE_TOKEN_HINT } from "@orcie/contract";
import { startServer, type RunningServer } from "../src/adapters/http/server.js";
import { openFileCredentials } from "../src/adapters/file-credentials.js";
import { FakeProvider } from "../src/adapters/fake-provider.js";
import { claudeProviderKeys } from "../src/adapters/claude-provider.js";
import { createProviderRegistry } from "../src/domain/provider-registry.js";
import type { CredentialStore } from "../src/ports.js";
import { ownerSession } from "./browser-auth.js";

/** The Claude provider as the server sees it: signed in exactly when the store holds its token. */
class StoreBackedClaude extends FakeProvider {
  failCheck = false;
  constructor(private readonly creds: CredentialStore) { super("claude"); }
  override async checkLogin() { if (this.failCheck) throw new Error("check failed"); return this.creds.get("provider", "claude") ? "ok" as const : "missing" as const; }
}

const CANARY = `sk-ant-oat01-CANARY${"q7".repeat(30)}`;
let dir = ""; let srv: RunningServer | undefined;
const logs: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); logs.length = 0; await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); });

async function boot(signedIn: boolean, enroll = true) {
  for (const m of ["log", "error", "warn", "info"] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { logs.push(a.map(String).join(" ")); });
  dir = mkdtempSync(join(tmpdir(), "orcie-d59-"));
  const credentials = openFileCredentials(dir, "default");
  if (signedIn) credentials.put("provider", "claude", `sk-ant-oat01-${"a".repeat(40)}`);
  const claude = new StoreBackedClaude(credentials);
  const providers = createProviderRegistry(); providers.register(claude);
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, credentials, hrProviderId: "claude", providerKeys: { claude: claudeProviderKeys(credentials) } });
  const owner = await ownerSession(srv.url, dir, enroll);
  const call = (method: string, path: string, body?: unknown, who: { cookie: string; csrf: string } | null = owner, raw?: string) => fetch(`${srv!.url}${path}`, {
    method, headers: { "content-type": "application/json", ...(who ? { cookie: who.cookie, "x-csrf-token": who.csrf } : {}) },
    ...(raw !== undefined ? { body: raw } : body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { credentials, claude, owner, call };
}
const stored = (c: CredentialStore) => c.get("provider", "claude");
const auditKinds = async (call: (m: string, p: string) => Promise<Response>) => JSON.stringify(await (await call("GET", "/api/audit?limit=200")).json());
const outsideCredentials = () => readdirSync(dir, { recursive: true }).map(String).filter((f) => !f.startsWith("credentials")).map((f) => { try { return readFileSync(join(dir, f)).toString("latin1"); } catch { return ""; } }).join("\n");

describe("Claude pasted-token sign-in (D59 step 1)", () => {
  it("stores a pasted token (line wraps and a newline cleaned), answers 204 with no body, audits without the token, and HR answers with no restart", async () => {
    const { credentials, call } = await boot(false);
    const hr = async () => ((await (await call("GET", "/api/agents")).json()) as { agents: Array<{ id: string; name: string; status: string; dmId?: string }> }).agents.find((a) => a.name === "HR")!;
    expect((await hr()).status).toBe("provider_signed_out");
    const r = await call("PUT", "/api/providers/claude", { token: `${CANARY.slice(0, 40)}\n${CANARY.slice(40)}\n` });
    expect(r.status).toBe(204);
    expect(await r.text()).toBe("");
    expect(stored(credentials)).toBe(CANARY);
    expect((await hr()).status).toBe("idle"); // cleared by the PUT itself, not the 3-second check
    const prov = await (await call("GET", "/api/providers")).json() as { providers: Array<{ id: string; signedIn: boolean }> };
    expect(prov.providers.find((p) => p.id === "claude")!.signedIn).toBe(true);
    const h = await hr();
    const dm = ((await (await call("GET", "/api/conversations")).json()) as { conversations: Array<{ id: string; kind?: string; agentId?: string }> }).conversations.find((c) => c.agentId === h.id || c.id === h.dmId)!;
    await call("POST", `/api/conversations/${dm.id}/messages`, { text: "hello HR", clientMessageId: "d59-1" });
    await srv!.idle();
    const msgs = ((await (await call("GET", `/api/conversations/${dm.id}/messages?limit=50`)).json()) as { messages: Array<{ senderRole: string; text: string }> }).messages;
    expect(msgs.some((m) => m.senderRole === "agent" && m.text.includes("hello HR"))).toBe(true);
    const audit = await auditKinds(call);
    expect(audit).toContain("provider.signed_in");
    // The canary: in no response, log line, audit row or file outside the credential store.
    expect(audit).not.toContain("CANARY"); expect(logs.join("\n")).not.toContain("CANARY"); expect(outsideCredentials()).not.toContain("CANARY");
    expect(JSON.stringify(prov)).not.toContain("CANARY");
  });

  it("refuses an API key, a zero-width character and junk with token_invalid (fixed text, no echo); stores nothing", async () => {
    const { credentials, call } = await boot(false);
    for (const t of [`sk-ant-api03-CANARY${"x".repeat(40)}`, `sk-ant-oat01-CANARY\u200b${"x".repeat(40)}`, "CANARY", ""]) {
      const r = await call("PUT", "/api/providers/claude", { token: t });
      expect(r.status).toBe(400);
      const b = await r.text();
      expect(JSON.parse(b)).toEqual({ error: CLAUDE_TOKEN_HINT, code: "token_invalid" });
      expect(b).not.toContain("CANARY");
    }
    expect(stored(credentials)).toBeUndefined();
    const audit = await auditKinds(call);
    expect(audit).toContain("provider.signin_failed"); expect(audit).not.toContain("CANARY");
  });

  it("bad_request for any other shape, a non-JSON body and a body over the cap, before anything is cleaned or stored", async () => {
    const { credentials, call } = await boot(false);
    for (const body of [{ token: CANARY, extra: 1 }, { tok: CANARY }, [CANARY], { token: 5 }]) {
      const r = await call("PUT", "/api/providers/claude", body);
      expect([r.status, ((await r.json()) as { code: string }).code]).toEqual([400, "bad_request"]);
    }
    expect((await call("PUT", "/api/providers/claude", undefined, undefined, "not json")).status).toBe(400);
    const big = await call("PUT", "/api/providers/claude", undefined, undefined, JSON.stringify({ token: CANARY + "a".repeat(CLAUDE_TOKEN_BODY_MAX) }));
    expect([big.status, ((await big.json()) as { code: string }).code]).toEqual([400, "bad_request"]);
    expect(stored(credentials)).toBeUndefined();
  });

  it("a member, no CSRF, and an owner without two-step sign-in can neither sign in nor sign out", async () => {
    const { credentials, call } = await boot(true);
    const before = stored(credentials);
    const plain = await ownerSession(srv!.url, dir, false); // the owner, two-step not passed in this session
    for (const m of ["PUT", "DELETE"]) {
      const r = await call(m, "/api/providers/claude", m === "PUT" ? { token: CANARY } : undefined, plain);
      // Two-step is set up but not passed in this session: the app-wide gate answers first.
      expect([r.status, ((await r.json()) as { error: string }).error]).toEqual([403, "2fa_required"]);
      const noCsrf = await fetch(`${srv!.url}/api/providers/claude`, { method: m, headers: { "content-type": "application/json", cookie: plain.cookie }, ...(m === "PUT" ? { body: JSON.stringify({ token: CANARY }) } : {}) });
      expect(noCsrf.status).toBe(403);
    }
    const token = readFileSync(join(dir, "service-token"), "utf8").trim();
    const ml = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ as: "person", email: "mia@example.com" }) });
    const mcookie = (ml.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
    const mcsrf = ((await (await fetch(`${srv!.url}/api/session`, { headers: { cookie: mcookie } })).json()) as { csrfToken: string }).csrfToken;
    const other = await call("DELETE", "/api/agents/none-such", undefined, { cookie: mcookie, csrf: mcsrf }); // any other owner-only route
    for (const m of ["PUT", "DELETE"]) {
      const r = await call(m, "/api/providers/claude", m === "PUT" ? { token: CANARY } : undefined, { cookie: mcookie, csrf: mcsrf });
      expect(r.status).toBe(other.status);
    }
    expect(stored(credentials)).toBe(before);
  });

  it("first run: an owner who never set up two-step sign-in gets 403 with code 2fa_required, so the page can send them to set it up", async () => {
    const { credentials, call } = await boot(true, false);
    const before = stored(credentials);
    for (const m of ["PUT", "DELETE"]) {
      const r = await call(m, "/api/providers/claude", m === "PUT" ? { token: CANARY } : undefined);
      expect([r.status, ((await r.json()) as { code: string }).code]).toEqual([403, "2fa_required"]);
    }
    expect(stored(credentials)).toBe(before);
  });

  it("sign-out removes the token and HR shows provider_signed_out at once; a failing provider check never fails a sign-in that worked", async () => {
    const { credentials, claude, call } = await boot(true);
    const hrStatus = async () => ((await (await call("GET", "/api/agents")).json()) as { agents: Array<{ name: string; status: string }> }).agents.find((a) => a.name === "HR")!.status;
    expect(await hrStatus()).toBe("idle");
    expect((await call("DELETE", "/api/providers/claude")).status).toBe(204);
    expect(stored(credentials)).toBeUndefined();
    expect(await hrStatus()).toBe("provider_signed_out");
    claude.failCheck = true;
    const r = await call("PUT", "/api/providers/claude", { token: CANARY });
    expect(r.status).toBe(204);
    expect(stored(credentials)).toBe(CANARY);
    expect(logs.join("\n")).not.toContain("CANARY");
  });
});
