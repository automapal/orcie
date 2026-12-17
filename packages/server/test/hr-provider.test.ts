// D138c: HR's first provider. Author: automapal-backend-dev-2.
import { describe, expect, it } from "vitest";
import { defaultModel } from "@orcie/contract";
import { hrProviderFor } from "../src/domain/hr-provider.js";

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
  it("another provider's key doesn't count", () => {
    expect(hrProviderFor(has("openai", "gemini"), "sonnet")).toEqual({ providerId: "claude", model: "sonnet" });
  });
});

// main.ts is a script (it starts the server on import), so its HR wiring is pinned by reading it: HR's provider must come from
// hrProviderFor and nothing may write it back as a literal "claude" (QA-2's nit on D138c).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
describe("main.ts HR wiring", () => {
  const main = readFileSync(fileURLToPath(new URL("../src/main.ts", import.meta.url)), "utf8");
  it("chooses HR's provider and model with hrProviderFor, from the stored sign-ins", () => {
    expect(main).toMatch(/const hrStart = real \? hrProviderFor\(\(id\) => openFileCredentials\(dataDir, workspaceId\)\.get\("provider", id\) !== undefined, /);
  });
  it("passes that choice to the server, and nowhere writes hrProviderId as a literal", () => {
    expect(main).toMatch(/hrProviderId: hrStart\.providerId/);
    expect(main).toMatch(/hrModel: hrStart\.model/);
    expect(main.match(/hrProviderId/g)?.length).toBe(1);
  });
});
