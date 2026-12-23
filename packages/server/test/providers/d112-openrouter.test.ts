import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { createAgentContainers } from "../../src/domain/agent-containers.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { ownerSession } from "../../test-support/browser-auth.js";

// D112: the owner switches an agent's provider after the hire, keeping its memory and work.

let dir = ""; let srv: RunningServer | undefined;
afterEach(async () => { skew.ms = 0; claudeP?.release(); orP?.release(); await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); });
const skew = { ms: 0 };
let claudeP: FakeProvider | undefined; let orP: FakeProvider | undefined;

async function boot(o: { browser?: boolean; twofa?: boolean } = {}) {
  dir = mkdtempSync(join(tmpdir(), "orcie-d100-"));
  const providers = createProviderRegistry();
  const claude = (claudeP = new FakeProvider("claude"));
  const orp = (orP = new FakeProvider("openrouter"));
  providers.register(claude); providers.register(orp);
  const runtime = new FakeRuntime();
  const credentials = openFileCredentials(dir, "default");
  for (const p of ["claude", "openrouter"]) credentials.put("provider", p, "test-login-not-a-secret"); // the containers start only for a signed-in provider
  const containers = createAgentContainers({ runtime, credentials, image: "orcie-agent:1", dataDir: dir, ...(o.browser ? { browser: { image: "orcie-browser:1", seccompProfile: join(dir, "seccomp.json") } } : {}) });
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, containers, hrProviderId: "claude", ...(o.browser ? { browserAvailable: true } : {}), clock: { now: () => new Date(Date.now() + skew.ms) } });
  const { cookie, csrf } = await ownerSession(srv.url, dir, o.twofa === true);
  const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const ada = await (await call("POST", "/api/agents", { name: "Ada", providerId: "claude", model: "opus", ...(o.browser ? { browser: true } : {}) })).json() as { id: string; dmId: string };
  let n = 0;
  const say = async (text: string) => { const r = await call("POST", `/api/conversations/${ada.dmId}/messages`, { text, clientMessageId: `m${++n}` }); expect(r.status).toBeLessThan(300); };
  const sw = (body: unknown) => call("PUT", `/api/agents/${ada.id}/resources`, body);
  const messages = async () => ((await (await call("GET", `/api/conversations/${ada.dmId}/messages`)).json()) as { messages: Array<{ senderRole: string; text: string }> }).messages;
  const agentNow = async () => ((await (await call("GET", "/api/agents")).json()) as { agents: Array<Record<string, unknown> & { id: string }> }).agents.find((x) => x.id === ada.id)!;
  return { claude, or: orp, runtime, call, ada, say, sw, messages, agentNow };
}
const code = async (r: Response) => [r.status, ((await r.json()) as { code?: string }).code];


const SECRET = "hunter2-OPENROUTER-VAULT-SECRET";
const MODEL = "openai/gpt-5";
describe("D112 OpenRouter as a provider (Claude Code behind it)", () => {
  it("a note made on Claude is used on OpenRouter; Claude again resumes its first session; the OpenRouter agent runs in the Claude image", async () => {
    const { claude, or, runtime, call, ada, say, sw, messages, agentNow } = await boot();
    claude.script([{ tools: [{ name: "remember", args: { text: "the launch codename is Bluefin" } }] }]);
    await say("note the codename");
    await srv!.idle();
    const firstClaude = claude.turns.at(-1)!.sessionOut;
    const r = await sw({ providerId: "openrouter", model: MODEL });
    expect(r.status, await r.clone().text()).toBe(202);
    await srv!.idle();
    expect(await agentNow()).toMatchObject({ providerId: "openrouter", model: MODEL });
    expect(runtime.specs.get(ada.id)?.image).toBe("orcie-agent:1"); // Claude Code's image: OpenRouter has none of its own
    expect((await messages()).filter((m) => m.senderRole === "system" && /now runs on OpenRouter/.test(m.text))).toHaveLength(1);
    const audit = ((await (await call("GET", "/api/audit?kind=agent.provider_changed")).json()) as { entries: Array<{ detail: string }> }).entries;
    expect(audit.map((e) => e.detail)).toEqual([`claude opus -> openrouter ${MODEL}`]);
    await say("what is the codename?");
    await srv!.idle();
    const o1 = or.turns.at(-1)!;
    expect(o1.sessionRef).toBeUndefined();
    expect(o1.model).toBe(MODEL);
    expect(o1.prompt).toContain("Bluefin");
    expect(o1.prompt).toContain("note the codename");
    expect((await sw({ providerId: "claude", model: "opus" })).status).toBe(202);
    await srv!.idle();
    await say("and now?");
    await srv!.idle();
    const back = claude.turns.at(-1)!;
    expect(back.sessionRef).toEqual({ providerId: "claude", value: firstClaude });
    expect(back.prompt).toContain("echo: what is the codename?");
  });

  it("an OpenRouter agent is refused the vault tools by the server, whatever the owner granted (mutation: openrouter added to serverDecides)", async () => {
    const { or, call, ada, say, sw, agentNow, runtime } = await boot({ browser: true });
    expect((await sw({ providerId: "openrouter", model: MODEL })).status).toBe(202);
    await srv!.idle();
    expect(await agentNow()).toMatchObject({ providerId: "openrouter" });
    const e = (await (await call("POST", "/api/vault", { service: "svc-login", account: "ops@example.com", secret: SECRET, url: "https://login.example/signin" })).json()) as { id: string };
    expect((await call("PUT", `/api/vault/${e.id}/grants`, { agentIds: [ada.id] })).status).toBe(200);
    or.script([{ text: "ok", tools: [{ name: "vault_list", args: {} }, { name: "vault_get", args: { service: "svc-login" } }] }]);
    await say("log in");
    await srv!.idle();
    expect(or.turns.at(-1)!.toolResults.map((t) => [t.name, t.ok])).toEqual([["vault_list", false], ["vault_get", false]]);
    expect(JSON.stringify(await (await call("GET", `/api/conversations/${ada.dmId}/messages`)).json())).not.toContain(SECRET);
    expect([...runtime.specs.keys()].filter((k) => k.includes("browser"))).toEqual([]); // no browser sidecar outside relaxed mode
  });

  it("D102 (c): in relaxed mode an OpenRouter agent gets its browser; outside it, no sidecar and no browser on the turn (mutation: openrouter missing from RELAXED_BROWSER_PROVIDERS)", async () => {
    const { or, runtime, call, ada, say, sw } = await boot({ browser: true, twofa: true });
    const r = runtime as unknown as { removeBrowser: (id: string) => Promise<void>; startBrowser: (s: { agentId: string }) => Promise<void>; browserControl: () => Promise<Record<string, unknown>> };
    r.removeBrowser = async () => {}; r.startBrowser = async () => {}; r.browserControl = async () => ({ held: false });
    expect((await sw({ providerId: "openrouter", model: MODEL })).status).toBe(202);
    await srv!.idle();
    await say("browse?"); await srv!.idle();
    expect(or.turns.at(-1)!.browser).not.toBe(true);
    expect(or.turns.at(-1)!.relaxed).not.toBe(true);
    expect(runtime.specs.get(ada.id)?.browser).toBeUndefined();
    expect((await call("PUT", "/api/safety/relaxed", { on: true })).status).toBe(200);
    await say("browse now?"); await srv!.idle();
    expect(or.turns.at(-1)).toMatchObject({ browser: true, relaxed: true });
    expect(runtime.specs.get(ada.id)?.browser).toBeDefined();
  });

  it("a switch or a hire on OpenRouter is refused without a key (provider_not_signed_in), and nothing starts", async () => {
    const { or, call, ada, sw, runtime } = await boot();
    or.login = "missing";
    expect(await code(await sw({ providerId: "openrouter", model: MODEL }))).toEqual([400, "provider_not_signed_in"]);
    expect(await code(await call("POST", "/api/agents", { name: "Bo", providerId: "openrouter", model: MODEL }))).toEqual([400, "provider_not_signed_in"]);
    expect(runtime.specs.get(ada.id)?.image).toBe("orcie-agent:1");
  });

  it("the picker's list is OpenRouter's own: a model from it can be hired, one outside it cannot", async () => {
    const { or, call } = await boot();
    or.account = ["meta-llama/llama-3.3-70b-instruct", "openai/gpt-5"];
    const hire = (model: string) => call("POST", "/api/agents", { name: "Cy", providerId: "openrouter", model });
    expect((await hire("meta-llama/llama-3.3-70b-instruct")).status).toBe(201);
    expect(await code(await hire("some/other-model"))).toEqual([400, "model_not_for_provider"]);
  });
});
