import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PROVIDERS } from "@orcie/contract";
import { startServer, type RunningServer } from "../src/adapters/http/server.js";
import { FakeProvider } from "../src/adapters/fake-provider.js";
import { createProviderRegistry } from "../src/domain/provider-registry.js";
import { checkModelFor, crossProviderModels } from "../src/domain/provider-models.js";
import { ownerSession } from "./browser-auth.js";

// P0 (plan row P, owner's rule): the provider is chosen at the hire and fixed after it; the model is one of that provider's.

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
  it("GET /api/models groups by provider with signedIn; hire and model changes stay within the provider; providerId is fixed", async () => {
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
    // providerId after the hire: refused, never ignored, on both routes; nothing changes.
    expect(await code(await call("PATCH", `/api/agents/${ada.id}`, { providerId: "openai" }))).toEqual([400, "provider_fixed"]);
    expect(await code(await call("PATCH", `/api/agents/${ada.id}`, { providerId: "claude", web: true }))).toEqual([400, "provider_fixed"]);
    expect(await code(await call("PUT", `/api/agents/${ada.id}/resources`, { providerId: "openai", model: "opus" }))).toEqual([400, "provider_fixed"]);
    const after = ((await (await call("GET", "/api/agents")).json()) as { agents: Array<{ id: string; providerId: string; model: string; web: boolean }> }).agents.find((a) => a.id === ada.id)!;
    expect([after.providerId, after.model, after.web]).toEqual(["claude", "opus", false]);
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
});
