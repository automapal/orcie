import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PROVIDERS } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { checkModelFor, crossProviderModels } from "../../src/domain/provider-models.js";
import { ownerSession } from "../../test-support/browser-auth.js";

// P0 (plan row P): the model is one of the agent's provider's. D100 (test/providers/d100-switch.test.ts): the provider can be switched.

const LISTS = { claude: { name: "Claude", models: ["sonnet", "opus", "haiku"] }, openai: { name: "OpenAI", models: ["gpt-a", "gpt-b"] } };

describe("provider models (unit)", () => {
  it("checks a model against its provider's built-in list; a provider without one isn't checked", () => {
    expect(checkModelFor("claude", "opus", LISTS)).toBeUndefined();
    expect(checkModelFor("claude", "gpt-a", LISTS)?.code).toBe("model_not_for_provider");
    expect(checkModelFor("fake", "anything", LISTS)).toBeUndefined();
  });
  it("start-up reset only for a model in another provider's built-in list, never for one in no list", () => {
    const agents = [
      { id: "a", providerId: "claude", model: "gpt-a" }, // another provider's: reset
      { id: "b", providerId: "claude", model: "claude-fetched-only" }, // in no built-in list: the owner chose it, kept
      { id: "c", providerId: "openai", model: "gpt-b" }, // its own: kept
      { id: "d", providerId: "openai", model: "opus" }, // another provider's: reset
      { id: "e", providerId: "fake", model: "sonnet" }, // a provider without a list: kept
    ];
    expect(crossProviderModels(agents, LISTS)).toEqual([{ agentId: "a", from: "gpt-a", to: "sonnet" }, { agentId: "d", from: "opus", to: "gpt-a" }]);
    expect(crossProviderModels(agents.map((a) => ({ ...a })), {})).toEqual([]);
  });

  it("an agent on a retired model moves to its provider's default; one the owner chose outside every list stays", () => {
    const lists = { ...LISTS, openai: { name: "OpenAI", models: ["gpt-new"], retired: ["gpt-old"] } };
    const agents = [{ id: "o", providerId: "openai", model: "gpt-old" }, { id: "p", providerId: "openai", model: "gpt-new" }, { id: "q", providerId: "openai", model: "gpt-custom" }];
    expect(crossProviderModels(agents, lists)).toEqual([{ agentId: "o", from: "gpt-old", to: "gpt-new", retired: true }]);
  });

  it("the shipped OpenAI list no longer offers gpt-5.5 and retires it (refused for Codex on a ChatGPT login)", async () => {
    const { PROVIDERS } = await import("@orcie/contract");
    expect(PROVIDERS["openai"]!.models).not.toContain("gpt-5.5");
    expect(PROVIDERS["openai"]!.retired).toEqual(expect.arrayContaining(["gpt-5.5", "gpt-6-sol"]));
    expect(PROVIDERS["openai"]!.models[0]).toBe("gpt-6-luna");
  });
});

let dir = ""; let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); });

async function boot() {
  dir = mkdtempSync(join(tmpdir(), "orcie-p0-"));
  const providers = createProviderRegistry();
  const claude = new FakeProvider("claude");
  providers.register(claude);
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "claude" });
  const { cookie, csrf } = await ownerSession(srv.url, dir, false);
  const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { claude, call };
}
const code = async (r: Response) => [r.status, ((await r.json()) as { code?: string }).code];

describe("P0 over HTTP", () => {
  it("GET /api/models groups by provider with signedIn; hire and model changes stay within the provider; PATCH refuses providerId", async () => {
    const { claude, call } = await boot();
    const m = await (await call("GET", "/api/models")).json() as { providers: Array<Record<string, unknown>>; models: string[] };
    expect(m.providers).toEqual(Object.entries(PROVIDERS).map(([id, p]) => ({ id, name: p.name, signedIn: id === "claude", models: p.models, defaultModel: p.models[0] })));
    expect(m.models).toEqual(["sonnet", "opus", "haiku"]);
    // Hire: a model that isn't the provider's, and a provider that isn't signed in, are refused and create nothing.
    expect(await code(await call("POST", "/api/agents", { name: "Ada", providerId: "claude", model: "gpt-5" }))).toEqual([400, "model_not_for_provider"]);
    claude.login = "missing";
    expect(await code(await call("POST", "/api/agents", { name: "Ada", providerId: "claude", model: "opus" }))).toEqual([400, "provider_not_signed_in"]);
    expect(((await (await call("GET", "/api/models")).json()) as { providers: Array<{ signedIn: boolean }> }).providers[0]!.signedIn).toBe(false);
    claude.login = "ok";
    const names = async () => ((await (await call("GET", "/api/agents")).json()) as { agents: Array<{ name: string }> }).agents.map((a) => a.name);
    expect(await names()).not.toContain("Ada");
    // Without a model: the provider's default.
    const ada = await (await call("POST", "/api/agents", { name: "Ada", providerId: "claude" })).json() as { id: string; model: string };
    expect(ada.model).toBe("sonnet");
    // Model changes: only the agent's own provider's models.
    expect((await call("PUT", `/api/agents/${ada.id}/resources`, { model: "opus" })).status).toBe(200);
    expect(await code(await call("PUT", `/api/agents/${ada.id}/resources`, { model: "gpt-5" }))).toEqual([400, "model_not_for_provider"]);
    // providerId: PATCH refuses it, never ignored (D100: the switch is PUT /resources, with a model of that provider); nothing changes.
    expect(await code(await call("PATCH", `/api/agents/${ada.id}`, { providerId: "openai" }))).toEqual([400, "provider_via_resources"]);
    expect(await code(await call("PATCH", `/api/agents/${ada.id}`, { providerId: "claude", web: true }))).toEqual([400, "provider_via_resources"]);
    expect(await code(await call("PUT", `/api/agents/${ada.id}/resources`, { providerId: "openai", model: "opus" }))).toEqual([400, "provider_not_signed_in"]); // OpenAI isn't signed in here
    const after = ((await (await call("GET", "/api/agents")).json()) as { agents: Array<{ id: string; providerId: string; model: string; web: boolean }> }).agents.find((a) => a.id === ada.id)!;
    expect([after.providerId, after.model, after.web]).toEqual(["claude", "opus", true]); // D62: web on by default, and the refused PATCH changed nothing
  });

  it("a shipped provider that isn't set up on this server gets provider_not_signed_in, not unknown providerId (QA on ebc7600)", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-p0-"));
    const providers = createProviderRegistry();
    providers.register(new FakeProvider("fake"));
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "fake" });
    const { cookie, csrf } = await ownerSession(srv.url, dir, false);
    const r = await fetch(`${srv.url}/api/agents`, { method: "POST", headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, body: JSON.stringify({ name: "Ada", providerId: "claude", model: "opus" }) });
    expect(await code(r)).toEqual([400, "provider_not_signed_in"]);
    const u = await fetch(`${srv.url}/api/agents`, { method: "POST", headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, body: JSON.stringify({ name: "Ada", providerId: "nope" }) });
    expect(u.status).toBe(400); // an id nobody ships stays unknown
  });

  it("HR's hire_agent gets the same refusals as tool errors, code first", async () => {
    const { claude, call } = await boot();
    const hr = ((await (await call("GET", "/api/agents")).json()) as { agents: Array<{ id: string; role: string; dmId: string }> }).agents.find((a) => a.role === "hr")!;
    claude.script([{ tools: [{ name: "hire_agent", args: { name: "Bo", model: "gpt-5" } }] }]);
    await call("POST", `/api/conversations/${hr.dmId}/messages`, { text: "please hire Bo", clientMessageId: "h1" });
    await srv!.idle();
    expect(claude.turns.at(-1)!.toolResults).toEqual([expect.objectContaining({ name: "hire_agent", ok: false, out: expect.stringMatching(/^model_not_for_provider: /) })]);
    const names = ((await (await call("GET", "/api/agents")).json()) as { agents: Array<{ name: string }> }).agents.map((a) => a.name);
    expect(names).not.toContain("Bo");
  });

  it("P0b: the provider's own model-not-found code moves the agent to the default, once; a transient failure never does", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-p0b-"));
    const providers = createProviderRegistry();
    const fake = new FakeProvider("fake");
    providers.register(fake);
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "fake" });
    const { cookie, csrf } = await ownerSession(srv.url, dir, false);
    const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const ada = await (await call("POST", "/api/agents", { name: "Ada", providerId: "fake", model: "owner-picked" })).json() as { id: string; dmId: string };
    const model = async () => ((await (await call("GET", "/api/agents")).json()) as { agents: Array<{ id: string; model: string }> }).agents.find((a) => a.id === ada.id)!.model;
    const resets = async () => ((await (await call("GET", "/api/audit")).json()) as { entries?: Array<{ kind: string }>; audit?: Array<{ kind: string }> });
    const countResets = async () => { const r = await resets(); return (r.entries ?? r.audit ?? (r as unknown as Array<{ kind: string }>)).filter((e) => e.kind === "agent.model_reset").length; };
    const say = async (text: string, id: string) => { await call("POST", `/api/conversations/${ada.dmId}/messages`, { text, clientMessageId: id }); await srv!.idle(); };
    // Transient failures (timeout, 5xx, 429, auth: all ordinary errors) leave the owner's choice alone.
    fake.script([{ fail: "transient" }]);
    await say("one", "m1");
    expect(await model()).toBe("owner-picked");
    expect(await countResets()).toBe(0);
    // The provider's own "model not found": the default, one audit row, one note in the DM; the next turn uses it.
    fake.script([{ fail: "model_not_found" }]);
    await say("two", "m2");
    expect(await model()).toBe("fake-default");
    expect(await countResets()).toBe(1);
    await say("three", "m3");
    expect(fake.turns.at(-1)!.model).toBe("fake-default");
    // Again on the default: nothing more to reset to, so no second row or note.
    fake.script([{ fail: "model_not_found" }]);
    await say("four", "m4");
    expect(await countResets()).toBe(1);
    const msgs = ((await (await call("GET", `/api/conversations/${ada.dmId}/messages?limit=50`)).json()) as { messages: Array<{ senderRole: string; text: string }> }).messages;
    expect(msgs.filter((m) => m.senderRole === "system" && /no longer exists at its provider/.test(m.text))).toHaveLength(1);
  });

  it("D69: a turn stopped by another turn's vault_get is audited and said plainly; the model is left alone", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-d69s-"));
    const providers = createProviderRegistry();
    const fake = new FakeProvider("fake");
    providers.register(fake);
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "fake" });
    const { cookie, csrf } = await ownerSession(srv.url, dir, false);
    const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const ada = await (await call("POST", "/api/agents", { name: "Ada", providerId: "fake", model: "owner-picked" })).json() as { id: string; dmId: string };
    fake.script([{ fail: "stopped_vault" }]);
    await call("POST", `/api/conversations/${ada.dmId}/messages`, { text: "one", clientMessageId: "s1" });
    await srv.idle();
    const r = (await (await call("GET", "/api/audit")).json()) as { entries?: Array<{ kind: string; agentId?: string; detail?: string }>; audit?: Array<{ kind: string; agentId?: string; detail?: string }> };
    const rows = (r.entries ?? r.audit ?? (r as unknown as Array<{ kind: string; agentId?: string; detail?: string }>)).filter((e) => e.kind === "vault.turn_stopped");
    expect(rows).toEqual([expect.objectContaining({ agentId: ada.id, detail: "another turn signed in with a password" })]);
    const msgs = ((await (await call("GET", `/api/conversations/${ada.dmId}/messages?limit=50`)).json()) as { messages: Array<{ senderRole: string; text: string }> }).messages;
    expect(msgs.filter((m) => /Ada stopped: another turn signed in with a password/.test(m.text))).toHaveLength(1);
    expect(((await (await call("GET", "/api/agents")).json()) as { agents: Array<{ id: string; model: string }> }).agents.find((a) => a.id === ada.id)!.model).toBe("owner-picked");
  });

  it("provider_signed_out: appears and clears with a stream event each way; sent while paused too; the refused turn's notice carries the code", async () => {
    const { claude, call } = await boot();
    const ada = await (await call("POST", "/api/agents", { name: "Ada", providerId: "claude" })).json() as { id: string; dmId: string };
    const status = async () => ((await (await call("GET", "/api/agents")).json()) as { agents: Array<{ id: string; status: string; paused?: true }> }).agents.find((a) => a.id === ada.id)!;
    expect((await status()).status).toBe("idle");
    // Read the owner stream while the provider signs out and in.
    const ctl = new AbortController();
    const { cookie } = await ownerSession(srv!.url, dir, false);
    const es = await fetch(`${srv!.url}/api/events`, { headers: { cookie }, signal: ctl.signal });
    let seen = "";
    const reading = (async () => { const dec = new TextDecoder(); try { for await (const c of es.body as unknown as AsyncIterable<Uint8Array>) seen += dec.decode(c, { stream: true }); } catch { /* aborted */ } })();
    const agentEvents = () => seen.split("\n").filter((l) => l.startsWith("data:")).map((l) => JSON.parse(l.slice(5)) as { type: string; agentId?: string; status?: string })
      .filter((e) => e.type === "agent" && e.agentId === ada.id).map((e) => e.status);
    const tick = () => new Promise((r) => setTimeout(r, 3300)); // the server checks sign-in every 3 s
    claude.login = "missing";
    await tick();
    expect((await status()).status).toBe("provider_signed_out");
    expect(agentEvents()).toContain("provider_signed_out");
    // A message now: the turn is refused, and the notice carries the code.
    await call("POST", `/api/conversations/${ada.dmId}/messages`, { text: "hi", clientMessageId: "s1" });
    await srv!.idle();
    const msgs = ((await (await call("GET", `/api/conversations/${ada.dmId}/messages?limit=50`)).json()) as { messages: Array<{ senderRole: string; noticeCode?: string }> }).messages;
    expect(msgs.filter((m) => m.senderRole === "system" && m.noticeCode === "provider_signed_out")).toHaveLength(1);
    // Paused too: the status stays provider_signed_out; the pause shows from `paused` (the page puts it first).
    expect((await call("POST", `/api/agents/${ada.id}/pause`, {})).status).toBe(200);
    expect(await status()).toMatchObject({ status: "provider_signed_out", paused: true });
    expect((await call("POST", `/api/agents/${ada.id}/resume`, {})).status).toBe(200);
    expect((await status()).status).toBe("provider_signed_out");
    // Signed in again: cleared, with an event.
    const before = agentEvents().length;
    claude.login = "ok";
    await tick();
    expect((await status()).status).toBe("idle");
    expect(agentEvents().slice(before)).toContain("idle");
    ctl.abort(); await reading;
  }, 20000);
});

describe("provider_not_signed_in says where to sign in (lead, 2026-12-05)", () => {
  it("OpenAI points to Settings → AI providers; Claude to orcie setup", async () => {
    const { providerNotSignedIn } = await import("../../src/domain/provider-models.js");
    expect(providerNotSignedIn("openai")).toEqual({ code: "provider_not_signed_in", error: "OpenAI isn't signed in: the owner can sign in under Settings → AI providers" });
    expect(providerNotSignedIn("claude").error).toBe("Claude isn't signed in: the owner can sign in under Settings → AI providers or with orcie provider signin claude");
  });
});
