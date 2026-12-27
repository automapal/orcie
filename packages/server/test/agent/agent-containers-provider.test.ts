import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createAgentContainers, ProviderUnknown } from "../../src/domain/agent-containers.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";
import { claudeProviderKeys, createClaudeProvider } from "../../src/adapters/claude-provider.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";

const OAUTH = "sk-ant-oat01-0123456789abcdefghij", OPENAI = JSON.stringify({ kind: "chatgpt", accessToken: "eyJchatgpt-access-0123456789", accountId: "acct_1" });
function setup(providers: Record<string, string>, signedIn: string[], more: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "acp-"));
  const credentials = openFileCredentials(dir, "ws");
  if (signedIn.includes("claude")) credentials.put("provider", "claude", OAUTH);
  if (signedIn.includes("openai")) credentials.put("provider", "openai", OPENAI);
  for (const p of signedIn.filter((x) => x !== "claude" && x !== "openai")) credentials.put("provider", p, "some-credential");
  const runtime = new FakeRuntime();
  const c = createAgentContainers({ runtime, credentials, dataDir: dir, image: "orcie-agent:1", images: { openai: "orcie-agent-codex:1", ...more },
    browser: { image: "orcie-browser:1", seccompProfile: "/x.json" } });
  c.useProvider((id) => providers[id]); c.useBrowser(() => true);
  return { c, runtime, credentials };
}

describe("AgentContainers per provider (P1)", () => {
  it("each agent gets its provider's image; an unset provider is refused, not run as Claude (owner: no default to Claude)", async () => {
    const { c, runtime } = setup({ ada: "claude", cody: "openai" }, ["claude", "openai"]);
    await c.ensure("ada"); await c.ensure("cody");
    expect(runtime.specs.get("ada")!.image).toBe("orcie-agent:1");
    expect(runtime.specs.get("cody")!.image).toBe("orcie-agent-codex:1");
    await expect(c.ensure("old")).rejects.toMatchObject({ code: "provider_unknown" });
    expect(runtime.specs.has("old")).toBe(false);
  });
  it("D138: a DeepSeek agent can run here, on the Claude image, once its key is stored; without the key it can't start", async () => {
    const { c, runtime } = setup({ dee: "deepseek", or: "openrouter" }, ["deepseek", "openrouter"]);
    expect(c.canRun?.("deepseek")).toBe(true);
    expect(c.canRun?.("unknown")).toBe(false);
    await c.ensure("dee"); await c.ensure("or");
    expect(runtime.specs.get("dee")!.image).toBe("orcie-agent:1");
    expect(runtime.specs.get("or")!.image).toBe("orcie-agent:1");
    const none = setup({ dee: "deepseek" }, []);
    await expect(none.c.ensure("dee")).rejects.toThrow();
  });
  it("D46: the env is the agent's own token and port only, never a provider credential, for both providers", async () => {
    const { c, runtime } = setup({ ada: "claude", cody: "openai" }, ["claude", "openai"]);
    await c.ensure("ada"); await c.ensure("cody");
    for (const id of ["ada", "cody"]) {
      const env = runtime.specs.get(id)!.env;
      expect(Object.keys(env).sort()).toEqual(["AGENT_PORT", "AGENT_TOKEN"]);
      expect(JSON.stringify(env)).not.toContain("sk-ant"); expect(JSON.stringify(env)).not.toContain("eyJchatgpt");
    }
  });
  it("fails closed: a provider not signed in, or with no image, starts nothing (never another provider's image)", async () => {
    const { c, runtime } = setup({ cody: "openai", gro: "grok" }, ["claude", "grok"]);
    await expect(c.ensure("cody")).rejects.toThrow(/openai is not signed in/);
    await expect(c.ensure("gro")).rejects.toThrow(/no agent image for provider grok/);
    expect(runtime.specs.size).toBe(0);
  });
  it("D129: the browser sidecar is a Claude or Codex agent's outside relaxed mode, not a Gemini one's (mutation: Claude-only providerBrowser, or gemini in BROWSER_PROVIDERS)", async () => {
    const { c, runtime } = setup({ ada: "claude", cody: "openai", gem: "gemini" }, ["claude", "openai", "gemini"]);
    await c.ensure("ada"); await c.ensure("cody");
    expect(runtime.specs.get("ada")!.browser).toBeDefined();
    expect(runtime.specs.get("cody")!.browser).toBeDefined();
    expect(c.hasBrowser!("gem")).toBe(false);
  });
});

describe("images from another build are refused (lead on 0.0.37)", () => {
  function withBuild(labels: Record<string, string>) {
    const dir = mkdtempSync(join(tmpdir(), "acb-"));
    const credentials = openFileCredentials(dir, "ws");
    credentials.put("provider", "claude", OAUTH); credentials.put("provider", "openai", OPENAI);
    const runtime = new FakeRuntime();
    let asked = 0;
    (runtime as unknown as { imageLabel: (i: string, k: string) => Promise<string | undefined> }).imageLabel = async (i, k) => { asked++; expect(k).toBe("com.automapal.orcie.version"); return labels[i]; };
    const c = createAgentContainers({ runtime, credentials, dataDir: dir, image: "orcie-agent:1", images: { openai: "orcie-agent-codex:1" },
      browser: { image: "orcie-browser:1", seccompProfile: "/x.json" }, build: "0.0.38+abc1234" });
    c.useProvider((id) => (id === "cody" ? "openai" : "claude"));
    return { c, runtime, asked: () => asked, browserOn: (on: boolean) => c.useBrowser(() => on) };
  }
  it("an image labelled with this build starts; the check is made once per image", async () => {
    const { c, runtime, asked } = withBuild({ "orcie-agent:1": "0.0.38+abc1234" });
    await c.ensure("ada"); await c.ensure("ada");
    expect(runtime.specs.get("ada")!.image).toBe("orcie-agent:1");
    expect(asked()).toBe(1);
  });
  it("an older or unlabelled agent image starts nothing and says to run orcie setup; so does an older Codex image", async () => {
    const old = withBuild({ "orcie-agent:1": "0.0.37+55f1450" });
    await expect(old.c.ensure("ada")).rejects.toThrow(/not from this Orcie; run `orcie setup`/);
    expect(old.runtime.specs.has("ada")).toBe(false);
    const none = withBuild({});
    await expect(none.c.ensure("ada")).rejects.toThrow(/run `orcie setup`/);
    const codex = withBuild({ "orcie-agent:1": "0.0.38+abc1234", "orcie-agent-codex:1": "0.0.37+55f1450" });
    await codex.c.ensure("ada");
    await expect(codex.c.ensure("cody")).rejects.toThrow(/orcie-agent-codex:1 is not from this Orcie/);
  });
  it("an older browser image leaves only the browser off: the agent starts without it, and the browser's own start refuses", async () => {
    const browser = withBuild({ "orcie-agent:1": "0.0.38+abc1234", "orcie-browser:1": "0.0.37+55f1450" });
    browser.browserOn(true);
    await browser.c.ensure("ada");
    expect(browser.runtime.specs.get("ada")!.image).toBe("orcie-agent:1");
    expect(browser.runtime.specs.get("ada")!.browser).toBeUndefined();
    (browser.runtime as unknown as { startBrowser: () => Promise<void> }).startBrowser = async () => {};
    await expect(browser.c.startBrowser("ada")).rejects.toThrow(/orcie-browser:1 is not from this Orcie; run `orcie setup`/);
  });
});


describe("GAPS 41: a removed provider stops turns (QA: removed-provider case)", () => {
  const drain = async (t: AsyncIterable<unknown>) => { for await (const _ of t) { /* to the end */ } };
  it("signed out (DELETE /api/providers/claude): the registry refuses, no container starts, no token is made, and a model call from a running turn never reaches upstream", async () => {
    const { c, runtime, credentials } = setup({ ada: "claude", bea: "claude" }, ["claude"]);
    const id = "0123456789abcdef01234567", B = JSON.stringify({ model: "claude-sonnet-5-5", max_tokens: 10, messages: [{ role: "user", content: "q" }] });
    const calls: Array<{ url: string; headers: string }> = [];
    let status: string | undefined, answered!: () => void;
    const answeredP = new Promise<void>((r) => { answered = r; });
    const enc = new TextEncoder();
    const provider = createClaudeProvider({ runtime, credentials, agentToken: c.token,
      fetch: (async (url: string, init: RequestInit = {}) => {
        calls.push({ url, headers: JSON.stringify(init.headers ?? {}) });
        const u = new URL(url);
        if (u.pathname === "/turn") return new Response(new ReadableStream({ async start(s) {
          s.enqueue(enc.encode(JSON.stringify({ type: "model_request", id, provider: "anthropic", method: "POST", path: "/v1/messages", headers: { "content-type": "application/json" }, length: B.length }) + "\n"));
          await answeredP; s.enqueue(enc.encode(JSON.stringify({ type: "error", message: "the CLI gave up" }) + "\n")); s.close();
        } }));
        if (u.pathname.startsWith("/modelbody/")) return new Response(B);
        if (u.pathname.startsWith("/modelresponse/")) { status = new Headers(init.headers).get("x-orcie-status") ?? undefined; answered(); return new Response("{}"); }
        return new Response("{}", { headers: { "content-type": "application/json" } }); // upstream: must not be reached
      }) as unknown as typeof fetch });
    const registry = createProviderRegistry(); registry.register(provider);

    await c.ensure("ada"); // ada was running before the sign-out
    expect((await registry.resolve("claude")).ok).toBe(true);
    expect(claudeProviderKeys(credentials).remove()).toBe(true); // what DELETE /api/providers/claude runs

    // The router asks the registry before every turn (conversation-router turnBody): refused, so no new turn starts.
    expect(await registry.resolve("claude")).toEqual({ ok: false, reason: "login-required" });
    // No container (re)starts, and an agent that never ran is given no agent token.
    await expect(c.ensure("ada")).rejects.toThrow(/claude is not signed in/);
    await expect(c.ensure("bea")).rejects.toThrow(/claude is not signed in/);
    expect(runtime.specs.has("bea")).toBe(false);
    expect(c.token("bea")).toBeUndefined();
    // A turn still running in ada's container asks for a model call: refused 503, never sent upstream, no credential anywhere.
    await expect(drain(provider.runTurn({ agentId: "ada", sessionRef: undefined, prompt: "hi", model: "sonnet" }))).rejects.toThrow(/the CLI gave up/);
    expect(status).toBe("503");
    expect(calls.every((x) => x.url.startsWith("http://127.0.0.1:"))).toBe(true);
    expect(JSON.stringify(calls)).not.toContain("sk-ant");

    // Removed from the registry outright: not available, never another provider.
    registry.remove("claude");
    expect(await registry.resolve("claude")).toEqual({ ok: false, reason: "unknown-provider" });
  });
});

describe("#642/#855: the skills snapshot reaches every agent that has skills", () => {
  it("a Claude, DeepSeek, OpenRouter, Codex or Gemini agent gets it; an agent without skills gets none (fails on the Claude-image-only mount)", async () => {
    const { c, runtime } = setup({ ada: "claude", dee: "deepseek", or: "openrouter", cody: "openai", gem: "gemini", none: "claude" }, ["claude", "openai", "deepseek", "openrouter", "gemini"], { gemini: "orcie-agent-gemini:1" });
    const snap = { dir: "/srv/skills/x/" + "a".repeat(64), hash: "a".repeat(64) };
    c.useSkills?.((id) => (id === "none" ? undefined : snap));
    for (const id of ["ada", "dee", "or", "cody", "gem", "none"]) await c.ensure(id);
    for (const id of ["ada", "dee", "or", "cody", "gem"]) expect(runtime.specs.get(id)!.skills).toEqual(snap);
    expect(runtime.specs.get("gem")!.image).toBe("orcie-agent-gemini:1");
    expect(runtime.specs.get("none")!.skills).toBeUndefined();
  });
});

describe("no default to Claude: an agent with no known provider (owner's rule) [automapal-orcie-be-4]", () => {
  // A runtime with the disk-limit calls, recording the image each one is given.
  function withDisks(providers: Record<string, string>) {
    const dir = mkdtempSync(join(tmpdir(), "acn-"));
    const credentials = openFileCredentials(dir, "ws");
    credentials.put("provider", "claude", OAUTH); credentials.put("provider", "openai", OPENAI);
    const runtime = new FakeRuntime();
    const calls: Array<{ call: string; image: string }> = [];
    Object.assign(runtime, {
      startBrowser: async () => { calls.push({ call: "startBrowser", image: "orcie-browser:1" }); },
      releaseDisks: async (_id: string, _d: string, images: { data: string }) => { calls.push({ call: "release", image: images.data }); },
      archiveDisk: async (_id: string, _d: string, _o: string, _n: string, _u: string, image: string) => { calls.push({ call: "archive", image }); return true; },
      resizeDisk: async (_id: string, _d: string, _gb: number, _u: string, image: string) => { calls.push({ call: "resize", image }); },
    });
    const c = createAgentContainers({ runtime, credentials, dataDir: dir, image: "orcie-agent:1", images: { openai: "orcie-agent-codex:1" },
      browser: { image: "orcie-browser:1", seccompProfile: "/x.json" }, disks: { dataGb: 20, browserGb: 2 } });
    c.useProvider((id) => providers[id]); c.useBrowser(() => true);
    return { c, runtime, calls };
  }
  it("start is refused with code provider_unknown before anything is made: no container, no token, no browser", async () => {
    const { c, runtime, calls } = withDisks({});
    const e = await c.ensure("ghost").catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ProviderUnknown);
    expect(e).toMatchObject({ code: "provider_unknown" });
    expect(runtime.specs.has("ghost")).toBe(false);
    expect(c.token("ghost")).toBeUndefined();
    expect(c.hasBrowser!("ghost")).toBe(false);
    expect(c.diskInfo!("ghost")).toEqual({ diskGb: 20 }); // no browser disk counted for it
    await expect(c.startBrowser("ghost")).rejects.toThrow(/no browser/);
    expect(calls).toEqual([]);
  });
  it("an empty stored provider is unknown too, not Claude", async () => {
    const { c, runtime } = withDisks({ blank: "" });
    await expect(c.ensure("blank")).rejects.toMatchObject({ code: "provider_unknown" });
    expect(runtime.specs.size).toBe(0);
  });
  it("release uses the stored provider's image, and is skipped when there is none (never the Claude image)", async () => {
    const { c, calls } = withDisks({ cody: "openai" });
    await c.retire("cody"); await c.retire("ghost");
    expect(calls).toEqual([{ call: "release", image: "orcie-agent-codex:1" }]);
  });
  it("archive uses the stored provider's image, and is refused when there is none (a skip would pack the old folder instead)", async () => {
    const { c, calls } = withDisks({ cody: "openai" });
    expect(await c.archive!("cody", "/out", "a.tar.gz")).toBe(true);
    await expect(c.archive!("ghost", "/out", "b.tar.gz")).rejects.toMatchObject({ code: "provider_unknown" });
    expect(calls).toEqual([{ call: "archive", image: "orcie-agent-codex:1" }]);
  });
  it("a disk resize is refused without a provider and leaves no lock behind; with one it uses that provider's image", async () => {
    const { c, calls } = withDisks({ cody: "openai" });
    let saved = 0;
    await expect(c.resizeDisk!("ghost", 30, () => saved++)).rejects.toMatchObject({ code: "provider_unknown" });
    await expect(c.resizeDisk!("ghost", 30, () => saved++)).rejects.toMatchObject({ code: "provider_unknown" }); // not DiskBusy
    await c.resizeDisk!("cody", 30, () => saved++);
    expect(saved).toBe(1);
    expect(calls).toEqual([{ call: "resize", image: "orcie-agent-codex:1" }]);
  });
});
