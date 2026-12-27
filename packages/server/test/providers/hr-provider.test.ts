// D138c: HR's first provider. Author: automapal-backend-dev-2.
import { describe, expect, it } from "vitest";
import { defaultModel, firstSignedIn, PROVIDER_ORDER, PROVIDERS } from "@orcie/contract";
import { hrFollowTarget, hrProviderFor, registeredSignIn } from "../../src/domain/hr-provider.js";

const has = (...ids: string[]) => (id: string) => ids.includes(id);
describe("hrProviderFor", () => {
  it("is Claude with the configured model when Claude is signed in, whether or not DeepSeek is", () => {
    expect(hrProviderFor(has("claude"), "sonnet")).toEqual({ providerId: "claude", model: "sonnet" });
    expect(hrProviderFor(has("claude", "deepseek"), "opus")).toEqual({ providerId: "claude", model: "opus" });
  });
  it("is DeepSeek (with the contract's default model, not a model name written here) when only DeepSeek is signed in", () => {
    expect(hrProviderFor(has("deepseek"), "sonnet")).toEqual({ providerId: "deepseek", model: defaultModel("deepseek") });
  });
  it("stays Claude when nothing is signed in (the page asks for the sign-in)", () => {
    expect(hrProviderFor(has(), "sonnet")).toEqual({ providerId: "claude", model: "sonnet" });
  });
  it("D148 (owner, 2026-12-18: \"no need to default to claude\"): any signed-in provider counts, in PROVIDER_ORDER", () => {
    expect(hrProviderFor(has("openai", "gemini"), "sonnet")).toEqual({ providerId: "openai", model: defaultModel("openai") });
    expect(hrProviderFor(has("gemini"), "sonnet")).toEqual({ providerId: "gemini", model: defaultModel("gemini") });
    expect(hrProviderFor(has("deepseek", "openai"), "sonnet").providerId).toBe(PROVIDER_ORDER.find((p) => p === "deepseek" || p === "openai"));
  });
});

describe("#1001 registeredSignIn [automapal-orcie-be-4]", () => {
  it("counts a stored sign-in only for a registered provider, so HR never starts on one without its image", () => {
    expect(hrProviderFor(registeredSignIn(["claude", "openai"], has("openai")), "sonnet")).toEqual({ providerId: "openai", model: defaultModel("openai") });
    expect(hrProviderFor(registeredSignIn(["claude"], has("openai")), "sonnet")).toEqual({ providerId: "claude", model: "sonnet" });
    expect(registeredSignIn(["claude", "openai"], has("claude"))("openai")).toBe(false);
  });
});

describe("D148 hrFollowTarget: HR moves only off a provider that isn't signed in, to the first one that is", () => {
  it("stays on a signed-in provider, even when it isn't first (the owner's choice)", () => {
    expect(hrFollowTarget("deepseek", has("claude", "deepseek"))).toBeUndefined();
    expect(hrFollowTarget("claude", has("claude"))).toBeUndefined();
  });
  it("moves to the first signed-in one when its own isn't, and nowhere when none is", () => {
    expect(hrFollowTarget("claude", has("openai"))).toBe("openai");
    expect(hrFollowTarget("claude", has("gemini", "openai"))).toBe("openai");
    expect(hrFollowTarget("openai", has())).toBeUndefined();
  });
});

describe("D148 firstSignedIn (contract): the one order the server and the web pick a default in", () => {
  it("is the PROVIDERS key order, Claude first, and picks nothing when nothing is signed in", () => {
    expect(PROVIDER_ORDER[0]).toBe("claude");
    expect(PROVIDER_ORDER).toEqual(Object.keys(PROVIDERS));
    expect(firstSignedIn([])).toBeUndefined();
    expect(firstSignedIn(["gemini", "openai"])).toBe("openai");
    expect(firstSignedIn((id) => id === "deepseek")).toBe("deepseek");
  });
});

// main.ts is a script (it starts the server on import), so its HR wiring is pinned by reading it: HR's provider must come from
// hrProviderFor and nothing may write it back as a literal "claude" (QA-2's nit on D138c).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
describe("main.ts HR wiring", () => {
  const main = readFileSync(fileURLToPath(new URL("../../src/main.ts", import.meta.url)), "utf8");
  it("chooses HR's provider and model with hrProviderFor, from the stored sign-ins of registered providers only (#1001)", () => {
    // #1001: only a registered provider's sign-in counts (an OpenAI sign-in without the Codex image refused to start). [automapal-orcie-be-4]
    expect(main).toMatch(/const hrStart = real \? hrProviderFor\(registeredSignIn\(real\.providers\.ids\(\), \(id\) => openFileCredentials\(dataDir, workspaceId\)\.get\("provider", id\) !== undefined\), /);
  });
  it("passes that choice to the server, and nowhere writes hrProviderId as a literal", () => {
    expect(main).toMatch(/hrProviderId: hrStart\.providerId/);
    expect(main).toMatch(/hrModel: hrStart\.model/);
    expect(main.match(/hrProviderId/g)?.length).toBe(1);
  });
});
