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

// D103: the owner switches an agent's provider after the hire, keeping its memory and work.

let dir = ""; let srv: RunningServer | undefined;
afterEach(async () => { skew.ms = 0; claudeP?.release(); geminiP?.release(); await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); });
const skew = { ms: 0 };
let claudeP: FakeProvider | undefined; let geminiP: FakeProvider | undefined;

async function boot(o: { browser?: boolean; twofa?: boolean } = {}) {
  dir = mkdtempSync(join(tmpdir(), "orcie-d100-"));
  const providers = createProviderRegistry();
  const claude = (claudeP = new FakeProvider("claude"));
  const gemini = (geminiP = new FakeProvider("gemini"));
  providers.register(claude); providers.register(gemini);
  const runtime = new FakeRuntime();
  const credentials = openFileCredentials(dir, "default");
  for (const p of ["claude", "gemini"]) credentials.put("provider", p, "test-login-not-a-secret"); // the containers start only for a signed-in provider
  const containers = createAgentContainers({ runtime, credentials, image: "orcie-agent:1", images: { gemini: "orcie-gemini:1" }, dataDir: dir, ...(o.browser ? { browser: { image: "orcie-browser:1", seccompProfile: join(dir, "seccomp.json") } } : {}) });
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, containers, hrProviderId: "claude", ...(o.browser ? { browserAvailable: true } : {}), clock: { now: () => new Date(Date.now() + skew.ms) } });
  const { cookie, csrf } = await ownerSession(srv.url, dir, o.twofa === true);
  const call = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const ada = await (await call("POST", "/api/agents", { name: "Ada", providerId: "claude", model: "opus", ...(o.browser ? { browser: true } : {}) })).json() as { id: string; dmId: string };
  let n = 0;
  const say = async (text: string) => { const r = await call("POST", `/api/conversations/${ada.dmId}/messages`, { text, clientMessageId: `m${++n}` }); expect(r.status).toBeLessThan(300); };
  const sw = (body: unknown) => call("PUT", `/api/agents/${ada.id}/resources`, body);
  const messages = async () => ((await (await call("GET", `/api/conversations/${ada.dmId}/messages`)).json()) as { messages: Array<{ senderRole: string; text: string }> }).messages;
  const agentNow = async () => ((await (await call("GET", "/api/agents")).json()) as { agents: Array<Record<string, unknown> & { id: string }> }).agents.find((x) => x.id === ada.id)!;
  return { claude, gemini, runtime, call, ada, say, sw, messages, agentNow };
}
const code = async (r: Response) => [r.status, ((await r.json()) as { code?: string }).code];

const SECRET = "hunter2-GEMINI-VAULT-SECRET";
describe("D103 Gemini as a third provider", () => {
  it("a note, a promise and a reminder made on Claude are used on Gemini; earlier messages are answered; Claude again resumes its first session", async () => {
    const { claude, gemini, runtime, call, ada, say, sw, messages, agentNow } = await boot();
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

    const r = await sw({ providerId: "gemini", model: "gemini-2.5-pro" });
    expect(r.status, await r.clone().text()).toBe(202); // accepted at once; the switch runs in the background
    expect(((await r.json()) as { agent: Record<string, unknown> }).agent).toMatchObject({ providerId: "claude", providerSwitch: { providerId: "gemini", model: "gemini-2.5-pro", stage: "waiting" } });
    await srv!.idle();
    const after = await agentNow();
    expect(after).toMatchObject({ providerId: "gemini", model: "gemini-2.5-pro" });
    expect(after).not.toHaveProperty("providerSwitch");
    expect(runtime.specs.get(ada.id)?.image).toBe("orcie-gemini:1"); // the new provider's image, same agent and storage
    const audit = ((await (await call("GET", "/api/audit?kind=agent.provider_changed")).json()) as { entries: Array<{ agentId: string; detail: string }> }).entries;
    expect(audit).toEqual([expect.objectContaining({ agentId: ada.id, detail: "claude opus -> gemini gemini-2.5-pro" })]);
    expect((await messages()).filter((m) => m.senderRole === "system" && /now runs on Gemini \(gemini-2.5-pro\)/.test(m.text))).toHaveLength(1);

    // The first Gemini turn: a fresh session, with the memory block (note and promise) and the conversation's earlier messages.
    await say("what is the codename?");
    await srv!.idle();
    const o1 = gemini.turns.at(-1)!;
    expect(o1.sessionRef).toBeUndefined();
    expect(o1.model).toBe("gemini-2.5-pro");
    expect(o1.prompt).toContain("Bluefin");
    expect(o1.prompt).toContain("send the Bluefin summary");
    expect(o1.prompt).toContain("note the codename, promise the summary and set a reminder"); // D87 history
    const claudeTurns = claude.turnCount;

    // The reminder set on Claude fires on Gemini.
    skew.ms += 31 * 60_000;
    await call("POST", "/api/pause", {}); await call("POST", "/api/resume", {}); // resuming fires what fell due
    await srv!.idle();
    expect(gemini.turns.at(-1)!.prompt).toContain("check the Bluefin build");
    expect(claude.turnCount).toBe(claudeTurns);

    // Back to Claude: its first session resumes, with what happened on Gemini since its last turn.
    expect((await sw({ providerId: "claude", model: "opus" })).status).toBe(202);
    await srv!.idle();
    expect(runtime.specs.get(ada.id)?.image).toBe("orcie-agent:1");
    await say("and now?");
    await srv!.idle();
    const back = claude.turns.at(-1)!;
    expect(back.sessionRef).toEqual({ providerId: "claude", value: firstClaude });
    expect(back.prompt).toContain("<history>");
    expect(back.prompt).toContain("what is the codename?");
    expect(back.prompt).toContain("echo: what is the codename?"); // Gemini's own reply
    // And the next Claude turn has nothing it missed: no history block.
    await say("thanks");
    await srv!.idle();
    expect(claude.turns.at(-1)!.prompt).not.toContain("<history>");
  });

  it("D103 + D102 (c): in relaxed mode a Gemini agent gets its browser (sidecar, tools, note, a relaxed turn); turned off, the sidecar goes at once (mutation: gemini missing from RELAXED_BROWSER_PROVIDERS)", async () => {
    const { gemini, runtime, call, ada, say, sw } = await boot({ browser: true, twofa: true });
    const removed: string[] = [];
    const r = runtime as unknown as { removeBrowser: (id: string) => Promise<void>; startBrowser: (s: { agentId: string }) => Promise<void>; browserControl: () => Promise<Record<string, unknown>> };
    r.removeBrowser = async (id) => { removed.push(id); };
    r.startBrowser = async () => {}; // the sidecar "starts" and takes the (empty) hold, so the turn gets the browser tools
    r.browserControl = async () => ({ held: false });
    expect((await sw({ providerId: "gemini", model: "gemini-2.5-pro" })).status).toBe(202);
    await srv!.idle();
    await say("browse?"); await srv!.idle();
    expect(gemini.turns.at(-1)!.browser).not.toBe(true);
    expect(gemini.turns.at(-1)!.relaxed).not.toBe(true);
    expect(runtime.specs.get(ada.id)?.browser).toBeUndefined();
    expect((await call("PUT", "/api/safety/relaxed", { on: true })).status).toBe(200);
    await say("browse now?"); await srv!.idle();
    expect(gemini.turns.at(-1)).toMatchObject({ browser: true, relaxed: true });
    expect(gemini.turns.at(-1)!.system).toContain("You have your own web browser");
    expect(runtime.specs.get(ada.id)?.browser).toBeDefined(); // its container is made with the browser socket
    removed.length = 0;
    expect((await call("PUT", "/api/safety/relaxed", { on: false })).status).toBe(200);
    expect(removed).toContain(ada.id);
    await say("and now?"); await srv!.idle();
    expect(gemini.turns.at(-1)!.browser).not.toBe(true);
    expect(gemini.turns.at(-1)!.relaxed).not.toBe(true);
    expect(await code(await call("POST", `/api/agents/${ada.id}/browser/restart`, {}))).toEqual([409, "browser_off"]);
  });

  it("a Gemini agent gets no vault tools and no browser, whatever the owner granted (default deny by provider)", async () => {
    const { gemini, call, ada, say, sw, agentNow, runtime } = await boot({ browser: true });
    expect((await sw({ providerId: "gemini", model: "gemini-2.5-pro" })).status).toBe(202);
    await srv!.idle();
    expect(await agentNow()).toMatchObject({ providerId: "gemini" });
    const e = (await (await call("POST", "/api/vault", { service: "svc-login", account: "ops@example.com", secret: SECRET, url: "https://login.example/signin" })).json()) as { id: string };
    expect((await call("PUT", `/api/vault/${e.id}/grants`, { agentIds: [ada.id] })).status).toBe(200);
    gemini.script([{ text: "ok", tools: [{ name: "vault_list", args: {} }, { name: "vault_get", args: { service: "svc-login" } }] }]);
    await say("log in");
    await srv!.idle();
    expect(gemini.turns.at(-1)!.toolResults.map((t) => [t.name, t.ok])).toEqual([["vault_list", false], ["vault_get", false]]);
    expect(JSON.stringify(await (await call("GET", `/api/conversations/${ada.dmId}/messages`)).json())).not.toContain(SECRET);
    // No browser sidecar for it: the agent's container spec after the switch has none.
    expect(runtime.specs.get(ada.id)?.image).toBe("orcie-gemini:1");
    expect([...runtime.specs.keys()].filter((k) => k.includes("browser"))).toEqual([]);
  });
});
