import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createAgentContainers } from "../src/domain/agent-containers.js";
import { openFileCredentials } from "../src/adapters/file-credentials.js";
import { FakeRuntime } from "../src/adapters/fake-runtime.js";

const OAUTH = "sk-ant-oat01-0123456789abcdefghij", OPENAI = JSON.stringify({ kind: "chatgpt", accessToken: "eyJchatgpt-access-0123456789", accountId: "acct_1" });
function setup(providers: Record<string, string>, signedIn: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "acp-"));
  const credentials = openFileCredentials(dir, "ws");
  if (signedIn.includes("claude")) credentials.put("provider", "claude", OAUTH);
  if (signedIn.includes("openai")) credentials.put("provider", "openai", OPENAI);
  for (const p of signedIn.filter((x) => x !== "claude" && x !== "openai")) credentials.put("provider", p, "some-credential");
  const runtime = new FakeRuntime();
  const c = createAgentContainers({ runtime, credentials, dataDir: dir, image: "orcie-agent:1", images: { openai: "orcie-agent-codex:1" },
    browser: { image: "orcie-browser:1", seccompProfile: "/x.json" } });
  c.useProvider((id) => providers[id]); c.useBrowser(() => true);
  return { c, runtime };
}

describe("AgentContainers per provider (P1)", () => {
  it("each agent gets its provider's image; an unset provider is Claude", async () => {
    const { c, runtime } = setup({ ada: "claude", cody: "openai" }, ["claude", "openai"]);
    await c.ensure("ada"); await c.ensure("cody"); await c.ensure("old");
    expect(runtime.specs.get("ada")!.image).toBe("orcie-agent:1");
    expect(runtime.specs.get("cody")!.image).toBe("orcie-agent-codex:1");
    expect(runtime.specs.get("old")!.image).toBe("orcie-agent:1");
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
