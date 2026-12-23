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

// D100: the owner switches an agent's provider after the hire, keeping its memory and work.

let dir = ""; let srv: RunningServer | undefined;
afterEach(async () => { skew.ms = 0; claudeP?.release(); openaiP?.release(); await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); });
const skew = { ms: 0 };
let claudeP: FakeProvider | undefined; let openaiP: FakeProvider | undefined;

async function boot(o: { browser?: boolean; twofa?: boolean } = {}) {
  dir = mkdtempSync(join(tmpdir(), "orcie-d100-"));
  const providers = createProviderRegistry();
  const claude = (claudeP = new FakeProvider("claude"));
  const openai = (openaiP = new FakeProvider("openai"));
  providers.register(claude); providers.register(openai);
  const runtime = new FakeRuntime();
  const credentials = openFileCredentials(dir, "default");
  for (const p of ["claude", "openai"]) credentials.put("provider", p, "test-login-not-a-secret"); // the containers start only for a signed-in provider
  const containers = createAgentContainers({ runtime, credentials, image: "orcie-agent:1", images: { openai: "orcie-codex:1" }, dataDir: dir, ...(o.browser ? { browser: { image: "orcie-browser:1", seccompProfile: join(dir, "seccomp.json") } } : {}) });
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, containers, hrProviderId: "claude", ...(o.browser ? { browserAvailable: true } : {}), clock: { now: () => new Date(Date.now() + skew.ms) } });
  const { cookie, csrf } = await ownerSession(srv.url, dir, o.twofa === true);
  const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const ada = await (await call("POST", "/api/agents", { name: "Ada", providerId: "claude", model: "opus", ...(o.browser ? { browser: true } : {}) })).json() as { id: string; dmId: string };
  let n = 0;
  const say = async (text: string) => { const r = await call("POST", `/api/conversations/${ada.dmId}/messages`, { text, clientMessageId: `m${++n}` }); expect(r.status).toBeLessThan(300); };
  const sw = (body: unknown) => call("PUT", `/api/agents/${ada.id}/resources`, body);
  const messages = async () => ((await (await call("GET", `/api/conversations/${ada.dmId}/messages`)).json()) as { messages: Array<{ senderRole: string; text: string }> }).messages;
  const agentNow = async () => ((await (await call("GET", "/api/agents")).json()) as { agents: Array<Record<string, unknown> & { id: string }> }).agents.find((x) => x.id === ada.id)!;
  return { claude, openai, runtime, call, ada, say, sw, messages, agentNow };
}
const code = async (r: Response) => [r.status, ((await r.json()) as { code?: string }).code];

describe("D100 provider switch over HTTP", () => {
  it("refuses a model of another provider, a provider not signed in, and extra fields; PATCH points to Resources", async () => {
    const { openai, call, ada, sw } = await boot();
    expect(await code(await sw({ providerId: "openai", model: "opus" }))).toEqual([400, "model_not_for_provider"]);
    expect(await code(await sw({ providerId: "openai" }))).toEqual([400, "bad_resources"]);
    expect(await code(await sw({ providerId: "openai", model: "gpt-6-luna", cpus: 2 }))).toEqual([400, "bad_resources"]);
    expect(await code(await sw({ providerId: "nope", model: "x" }))).toEqual([400, "bad_resources"]);
    openai.login = "missing";
    expect(await code(await sw({ providerId: "openai", model: "gpt-6-luna" }))).toEqual([400, "provider_not_signed_in"]);
    expect(await code(await call("PATCH", `/api/agents/${ada.id}`, { providerId: "openai" }))).toEqual([400, "provider_via_resources"]);
    // Its own provider is no change: the rest of the body applies as before.
    expect((await sw({ providerId: "claude", model: "haiku" })).status).toBe(200);
    const a = ((await (await call("GET", "/api/agents")).json()) as { agents: Array<{ id: string; providerId: string; model: string }> }).agents.find((x) => x.id === ada.id)!;
    expect([a.providerId, a.model]).toEqual(["claude", "haiku"]);
  });

  it("a note, a promise and a reminder made on Claude are used on OpenAI; earlier messages are answered; Claude again resumes its first session", { timeout: 15_000 }, async () => {
    const { claude, openai, runtime, call, ada, say, sw, messages, agentNow } = await boot();
    claude.script([{ tools: [
      { name: "remember", args: { text: "the launch codename is Bluefin" } },
      { name: "promise_add", args: { text: "send the Bluefin summary" } },
      { name: "remind_me", args: { in: "30m", note: "check the Bluefin build" } },
    ] }]);
    await say("note the codename, promise the summary and set a reminder");
    await srv!.idle();
    expect(claude.turns.at(-1)!.toolResults.map((t) => [t.name, t.ok])).toEqual([["remember", true], ["promise_add", true], ["remind_me", true]]);
    const firstClaude = claude.turns.at(-1)!.sessionOut;
    expect(runtime.specs.get(ada.id)?.image).toBe("orcie-agent:1");

    const r = await sw({ providerId: "openai", model: "gpt-6-luna" });
    expect(r.status, await r.clone().text()).toBe(202); // accepted at once; the switch runs in the background
    expect(((await r.json()) as { agent: Record<string, unknown> }).agent).toMatchObject({ providerId: "claude", providerSwitch: { providerId: "openai", model: "gpt-6-luna", stage: "waiting" } });
    await srv!.idle();
    const after = await agentNow();
    expect(after).toMatchObject({ providerId: "openai", model: "gpt-6-luna" });
    expect(after).not.toHaveProperty("providerSwitch");
    expect(runtime.specs.get(ada.id)?.image).toBe("orcie-codex:1"); // the new provider's image, same agent and storage
    const audit = ((await (await call("GET", "/api/audit?kind=agent.provider_changed")).json()) as { entries: Array<{ agentId: string; detail: string }> }).entries;
    expect(audit).toEqual([expect.objectContaining({ agentId: ada.id, detail: "claude opus -> openai gpt-6-luna" })]);
    expect((await messages()).filter((m) => m.senderRole === "system" && /now runs on OpenAI \(gpt-6-luna\)/.test(m.text))).toHaveLength(1);

    // The first OpenAI turn: a fresh session, with the memory block (note and promise) and the conversation's earlier messages.
    await say("what is the codename?");
    await srv!.idle();
    const o1 = openai.turns.at(-1)!;
    expect(o1.sessionRef).toBeUndefined();
    expect(o1.model).toBe("gpt-6-luna");
    expect(o1.prompt).toContain("Bluefin");
    expect(o1.prompt).toContain("send the Bluefin summary");
    expect(o1.prompt).toContain("note the codename, promise the summary and set a reminder"); // D87 history
    const claudeTurns = claude.turnCount;

    // The reminder set on Claude fires on OpenAI.
    skew.ms += 31 * 60_000;
    await call("POST", "/api/pause", {}); await call("POST", "/api/resume", {}); // resuming fires what fell due
    await srv!.idle();
    expect(openai.turns.at(-1)!.prompt).toContain("check the Bluefin build");
    expect(claude.turnCount).toBe(claudeTurns);

    // Back to Claude: its first session resumes, with what happened on OpenAI since its last turn.
    expect((await sw({ providerId: "claude", model: "opus" })).status).toBe(202);
    await srv!.idle();
    expect(runtime.specs.get(ada.id)?.image).toBe("orcie-agent:1");
    await say("and now?");
    await srv!.idle();
    const back = claude.turns.at(-1)!;
    expect(back.sessionRef).toEqual({ providerId: "claude", value: firstClaude });
    expect(back.prompt).toContain("<history>");
    expect(back.prompt).toContain("what is the codename?");
    expect(back.prompt).toContain("echo: what is the codename?"); // OpenAI's own reply
    // And the next Claude turn has nothing it missed: no history block.
    await say("thanks");
    await srv!.idle();
    expect(claude.turns.at(-1)!.prompt).not.toContain("<history>");
  });

  it("retries a failed container start and completes the switch when the retry succeeds", async () => {
    const { runtime, ada, sw, agentNow } = await boot();
    let codexStarts = 0;
    const ensure = runtime.ensure.bind(runtime);
    runtime.ensure = async (spec) => {
      if (spec.image === "orcie-codex:1" && ++codexStarts === 1) throw new Error("temporary runtime error");
      return ensure(spec);
    };
    expect((await sw({ providerId: "openai", model: "gpt-6-luna" })).status).toBe(202);
    await srv!.idle();
    expect(codexStarts).toBe(2);
    expect(await agentNow()).toMatchObject({ providerId: "openai", model: "gpt-6-luna" });
    expect(runtime.specs.get(ada.id)?.image).toBe("orcie-codex:1");
  });

  it("a container that won't start on the new image leaves the agent on its provider, says so, and audits nothing", async () => {
    const { runtime, call, ada, sw, messages, agentNow } = await boot();
    const vaultSecret = "provider-switch-vault-secret";
    const entry = (await (await call("POST", "/api/vault", { service: "switch-test", account: "agent", secret: vaultSecret, url: "https://login.example/signin" })).json()) as { id: string };
    expect((await call("PUT", `/api/vault/${entry.id}/grants`, { agentIds: [ada.id] })).status).toBe(200);
    let codexStarts = 0;
    const tokenCanary = "ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ12345678";
    const ensure = runtime.ensure.bind(runtime);
    runtime.ensure = async (spec) => { if (spec.image === "orcie-codex:1") { codexStarts++; throw new Error(`no such image ${tokenCanary} ${vaultSecret}`); } return ensure(spec); };
    expect((await sw({ providerId: "openai", model: "gpt-6-luna" })).status).toBe(202);
    await srv!.idle();
    expect(codexStarts).toBe(2); // one retry before switching back
    expect(await agentNow()).toMatchObject({ providerId: "claude", model: "opus" });
    expect(await agentNow()).not.toHaveProperty("providerSwitch");
    expect(runtime.specs.get(ada.id)?.image).toBe("orcie-agent:1");
    const failureText = (await messages()).map((m) => m.text).join("\n");
    expect(failureText).toContain("Container error: no such image [token:github] [redacted]; retry: no such image [token:github] [redacted]");
    expect(failureText).not.toContain(tokenCanary);
    expect(failureText).not.toContain(vaultSecret);
    const audit = ((await (await call("GET", "/api/audit?kind=agent.provider_changed")).json()) as { entries: unknown[] }).entries;
    expect(audit).toEqual([]);
  });

  it("does not roll back to a provider that is signed out when the new container cannot start", async () => {
    const { claude, runtime, call, ada, sw, messages, agentNow } = await boot();
    claude.login = "missing";
    let codexStarts = 0;
    const ensure = runtime.ensure.bind(runtime);
    runtime.ensure = async (spec) => { if (spec.image === "orcie-codex:1") { codexStarts++; throw new Error("no such image"); } return ensure(spec); };
    expect((await sw({ providerId: "openai", model: "gpt-6-luna" })).status).toBe(202);
    await srv!.idle();
    expect(codexStarts).toBe(2); // retries once and never recreates the signed-out Claude provider
    expect(await agentNow()).toMatchObject({ providerId: "openai", model: "gpt-6-luna" });
    expect(await agentNow()).not.toHaveProperty("providerSwitch");
    expect(runtime.specs.has(ada.id)).toBe(false); // the failed new image did not leave a Claude container behind
    expect((await messages()).filter((m) => /could not start on OpenAI \(gpt-6-luna\), but remains on it because Claude is not signed in\. Container error: no such image; retry: no such image/.test(m.text))).toHaveLength(1);
    const audit = ((await (await call("GET", "/api/audit?kind=agent.provider_changed")).json()) as { entries: Array<{ agentId: string; detail: string }> }).entries;
    expect(audit).toEqual([expect.objectContaining({ agentId: ada.id, detail: "claude opus -> openai gpt-6-luna (container failed to start)" })]);
  });

  it("D129: on OpenAI the agent keeps its browser outside relaxed mode (sidecar kept at the switch, browser note, browser on the turn, not relaxed) (mutation: Claude-only providerBrowser)", async () => {
    const { claude, openai, runtime, call, ada, say, sw } = await boot({ browser: true });
    const removed: string[] = [];
    const r = runtime as unknown as { removeBrowser: (id: string) => Promise<void>; startBrowser: (s: { agentId: string }) => Promise<void>; browserControl: () => Promise<Record<string, unknown>> };
    r.removeBrowser = async (id) => { removed.push(id); };
    r.startBrowser = async () => {}; // the sidecar "starts" and takes the (empty) hold, so the turn gets the browser tools
    r.browserControl = async () => ({ held: false });
    await say("hello");
    await srv!.idle();
    expect(claude.turns.at(-1)!.system).toContain("You have your own web browser");
    removed.length = 0;
    expect((await sw({ providerId: "openai", model: "gpt-6-luna" })).status).toBe(202);
    await srv!.idle();
    expect(removed).not.toContain(ada.id); // the sidecar and its logins stay across the switch
    await say("can you browse?");
    await srv!.idle();
    const sys = openai.turns.at(-1)!.system ?? "";
    expect(sys).toContain("You have your own web browser");
    expect(sys).not.toContain("You have no web browser");
    expect(openai.turns.at(-1)!.browser).toBe(true);
    expect(openai.turns.at(-1)!.relaxed).not.toBe(true); // the vault tools stay off (vault-tools refuses them for this provider)
    expect(runtime.specs.get(ada.id)?.browser).toBeDefined(); // its container is made with the browser socket
    expect((await sw({ providerId: "claude", model: "opus" })).status).toBe(202);
    await srv!.idle();
    await say("and now?");
    await srv!.idle();
    expect(claude.turns.at(-1)!.system).toContain("You have your own web browser");
  });

  it("D129 + D102: relaxed mode turned on and off changes only `relaxed` on a Codex agent's turns; its browser stays (mutation: openai only in RELAXED_BROWSER_PROVIDERS)", { timeout: 15_000 }, async () => {
    const { openai, runtime, call, ada, say, sw } = await boot({ browser: true, twofa: true });
    const removed: string[] = [];
    const r = runtime as unknown as { removeBrowser: (id: string) => Promise<void>; startBrowser: (s: { agentId: string }) => Promise<void>; browserControl: () => Promise<Record<string, unknown>> };
    r.removeBrowser = async (id) => { removed.push(id); };
    r.startBrowser = async () => {};
    r.browserControl = async () => ({ held: false });
    expect((await sw({ providerId: "openai", model: "gpt-6-luna" })).status).toBe(202);
    await srv!.idle();
    await say("browse?"); await srv!.idle();
    expect(openai.turns.at(-1)).toMatchObject({ browser: true });
    expect(openai.turns.at(-1)!.relaxed).not.toBe(true);
    expect((await call("PUT", "/api/safety/relaxed", { on: true })).status).toBe(200);
    await say("browse now?"); await srv!.idle();
    expect(openai.turns.at(-1)).toMatchObject({ browser: true, relaxed: true });
    removed.length = 0;
    expect((await call("PUT", "/api/safety/relaxed", { on: false })).status).toBe(200);
    expect(removed).not.toContain(ada.id);
    await say("and now?"); await srv!.idle();
    expect(openai.turns.at(-1)!.browser).toBe(true);
    expect(openai.turns.at(-1)!.relaxed).not.toBe(true);
  });

  it("waits for a running turn; a message sent during the switch runs once, on the new provider", async () => {
    const { claude, openai, call, ada, say, sw, messages, agentNow } = await boot();
    claude.script([{ text: "long work", tools: [{ name: "Bash", args: {}, hold: true }] }]);
    await say("start the long work");
    for (let i = 0; i < 100 && claude.turns.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
    const before = Date.now();
    const accepted = await sw({ providerId: "openai", model: "gpt-6-luna" });
    expect(accepted.status).toBe(202);
    const startedAt = ((await accepted.json()) as { agent: { providerSwitch: { startedAt: string } } }).agent.providerSwitch.startedAt;
    expect(Date.parse(startedAt)).toBeGreaterThanOrEqual(before - 1000); // the server's clock, when the owner started it
    expect(Date.parse(startedAt)).toBeLessThanOrEqual(Date.now() + 1000);
    expect(new Date(Date.parse(startedAt)).toISOString()).toBe(startedAt);
    await say("queued while switching");
    await new Promise((r) => setTimeout(r, 50));
    expect(openai.turns).toHaveLength(0); // nothing starts during the switch
    expect(claude.turns).toHaveLength(1);
    expect(await agentNow()).toMatchObject({ providerId: "claude", providerSwitch: { providerId: "openai", stage: "waiting", startedAt } }); // a reload sees it, same start
    expect(await code(await sw({ providerId: "openai", model: "gpt-5.6-luna" }))).toEqual([409, "provider_switch_running"]);
    expect(await code(await call("POST", `/api/agents/${ada.id}/layoff`, { confirm: "Ada" }))).toEqual([409, "provider_switch_running"]); // not "already being laid off"
    claude.release(); // the running turn ends and posts, on Claude
    await srv!.idle();
    expect(await agentNow()).toMatchObject({ providerId: "openai", model: "gpt-6-luna" });
    expect(claude.turns).toHaveLength(1);
    expect(openai.turns).toHaveLength(1);
    expect(openai.turns[0]!.prompt).toContain("queued while switching");
    const texts = (await messages()).map((m) => m.text);
    expect(texts).toContain("long work");
    expect(texts.filter((t) => t === "echo: queued while switching")).toHaveLength(1);
    void ada;
  });
});
