// D148 (owner, 2026-12-18: "no need to default to claude"): HR follows the first signed-in provider; a hire with no provider named
// goes to a signed-in one; with nothing signed in no provider is named. [automapal-orcie-be-4]
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi, afterEach, describe, expect, it } from "vitest";
import { defaultModel } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import { openSqliteStore } from "../../src/adapters/sqlite-store.js";
import { createHiring } from "../../src/domain/hiring.js";
import type { ToolContext } from "../../src/ports.js";
import type { AgentContainers } from "../../src/domain/agent-containers.js";

// the slowest end-to-end files: these start real servers, so a loaded host needs more than the 20 s default
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let dir = ""; let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true }); });

async function boot(o: { claude?: boolean; openai?: boolean; containers?: AgentContainers } = {}) {
  dir = mkdtempSync(join(tmpdir(), "orcie-d148-"));
  const providers = createProviderRegistry();
  const claude = new FakeProvider("claude"), openai = new FakeProvider("openai");
  claude.login = o.claude === true ? "ok" : "missing"; openai.login = o.openai === true ? "ok" : "missing";
  providers.register(claude); providers.register(openai);
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "claude", hrModel: "sonnet", ...(o.containers ? { containers: o.containers } : {}) });
  const { cookie, csrf } = await ownerSession(srv.url, dir, false);
  const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const hr = () => srv!.store.agent("hr")!;
  const dm = async () => ((await (await call("GET", `/api/conversations/${hr().dmId}/messages`)).json()) as { messages: Array<{ senderRole: string; text: string; noticeReason?: string }> }).messages;
  return { claude, openai, call, hr, dm };
}
/** The provider poll runs every 3 s; wait for it (and the switch it starts) up to 8 s. */
const until = async (ok: () => boolean | Promise<boolean>) => { for (let i = 0; i < 160; i++) { if (await ok()) return; await new Promise((r) => setTimeout(r, 50)); } throw new Error("never"); };

describe("D148 HR follows the first signed-in provider", () => {
  it("a fresh box: HR on Claude with nothing signed in moves to OpenAI once OpenAI is signed in, and its DM says so", async () => {
    const b = await boot();
    expect(b.hr().providerId).toBe("claude");
    b.openai.login = "ok";
    await until(() => b.hr().providerId === "openai");
    await srv!.idle();
    expect(b.hr().model).toBe(defaultModel("openai"));
    const line = (await b.dm()).find((m) => m.senderRole === "system" && m.noticeReason === "agent.switched_provider");
    expect(line?.text.startsWith(`HR now runs on OpenAI (${defaultModel("openai")})`)).toBe(true);
  });
  it("an HR on a signed-in provider is never moved, even when another is signed in too", async () => {
    const b = await boot({ claude: true, openai: true });
    await new Promise((r) => setTimeout(r, 3500)); // one provider poll
    await srv!.idle();
    expect(b.hr().providerId).toBe("claude");
  });
});

describe("D148 a failed follow isn't retried on every provider check", () => {
  it("HR's recreate on OpenAI throws: one follow (start + one retry), HR kept on OpenAI, one notice, and no more attempts over later polls or a re-sign-in", async () => {
    let onOpenai = 0;
    // Every container call is a no-op, except that HR's recreate throws while HR is stored on OpenAI (as Codex's does today).
    const containers = new Proxy({}, { get: (_t, k) => k === "then" ? undefined : k === "recreate"
      ? async (id: string) => { if (srv?.store.agent(id)?.providerId === "openai") { onOpenai++; throw new Error("codex image broken"); } return { state: "running" }; }
      : async () => ({ state: "running" }) }) as unknown as AgentContainers;
    const b = await boot({ containers });
    b.openai.login = "ok";
    await until(() => onOpenai === 2); // D100: the start is retried once
    await new Promise((r) => setTimeout(r, 7000)); // two more provider polls
    await srv!.idle();
    expect(onOpenai).toBe(2);
    // Claude is signed out, so the switch keeps the target (be-2's D100 fix) instead of rolling back.
    expect(b.hr().providerId).toBe("openai");
    const notices = async () => (await b.dm()).filter((m) => m.noticeReason === "agent.switch_failed_kept" || m.noticeReason === "agent.switch_failed");
    expect((await notices()).map((m) => m.noticeReason)).toEqual(["agent.switch_failed_kept"]);
    // HR's own provider is signed in again after a sign-out and sign-in: hrFollow has nothing to move, so no new attempt.
    b.openai.login = "missing"; await new Promise((r) => setTimeout(r, 3500));
    b.openai.login = "ok"; await new Promise((r) => setTimeout(r, 3500));
    await srv!.idle();
    expect(onOpenai).toBe(2);
    expect(b.hr().providerId).toBe("openai");
    expect(await notices()).toHaveLength(1);
  }, 30_000);
});

describe("D148 nothing signed in: no provider is named", () => {
  it("HR's DM turn says to sign in to an AI provider, and names none", async () => {
    const b = await boot();
    await b.call("POST", `/api/conversations/${b.hr().dmId}/messages`, { text: "hello", clientMessageId: "n1" });
    await srv!.idle();
    const sys = (await b.dm()).filter((m) => m.senderRole === "system");
    expect(sys.map((m) => [m.noticeReason, m.text])).toContainEqual(["turn.no_provider_signed_in", "Sign in to an AI provider to start."]);
    for (const m of sys) expect(m.text).not.toMatch(/Claude|OpenAI/);
  });
  it("with one provider signed in, the signed-out agent's notice is the usual one", async () => {
    const b = await boot({ openai: true });
    const bo = srv!.store.createAgent({ name: "Bo", providerId: "claude", model: "sonnet" });
    await b.call("POST", `/api/conversations/${bo.dmId}/messages`, { text: "hello", clientMessageId: "n2" });
    await srv!.idle();
    const msgs = ((await (await b.call("GET", `/api/conversations/${bo.dmId}/messages`)).json()) as { messages: Array<{ noticeReason?: string }> }).messages;
    expect(msgs.map((m) => m.noticeReason)).toContain("turn.provider_signed_out");
  });
});

describe("D148 HR's hire with no provider named", () => {
  it("goes to HR's own provider when it is signed in", async () => {
    const b = await boot({ claude: true, openai: true });
    b.claude.script([{ tools: [{ name: "hire_agent", args: { name: "Pia" } }] }]);
    await b.call("POST", `/api/conversations/${b.hr().dmId}/messages`, { text: "hire Pia", clientMessageId: "h1" });
    await srv!.idle();
    expect(srv!.store.agents().find((a) => a.name === "Pia")?.providerId).toBe("claude");
  });
  it("goes to the first signed-in provider when HR's own isn't, and is refused without naming one when none is (createHiring)", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-d148h-"));
    const clock = { now: () => new Date("2026-12-18T12:00:00Z") };
    const store = openSqliteStore(dir, clock, "w");
    try {
      const hr = store.ensureHr("claude", "sonnet");
      const signed = new Set<string>(["gemini", "openai"]);
      const hiring = createHiring({ store, providerIds: () => ["claude", "openai", "gemini"], signedIn: async (p) => signed.has(p), host: { cpus: 8, memoryMb: 16384 }, audit: { record: () => {}, recent: () => [], page: () => [] }, clock });
      const hire = (args: unknown) => Promise.resolve().then(() => hiring.call({ agentId: hr.id, conversationId: hr.dmId, tainted: false, ownerOnly: true } as ToolContext, "hire_agent", args));
      expect(await hire({ name: "Pia" })).toContain("hired Pia");
      expect(store.agents().find((a) => a.name === "Pia")).toMatchObject({ providerId: "openai", model: defaultModel("openai") });
      // Named explicitly: the owner's (HR's) choice is kept, and refused as before when it isn't signed in.
      await expect(hire({ name: "Cy", providerId: "claude" })).rejects.toThrow(/provider_not_signed_in|not signed in/);
      signed.clear();
      await expect(hire({ name: "Bo" })).rejects.toThrow("no_provider_signed_in: Sign in to an AI provider to start.");
      expect(store.agents().some((a) => a.name === "Bo")).toBe(false);
    } finally { store.close(); }
  });
});
