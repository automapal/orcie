// The web's provider order is the contract's PROVIDERS key order, signed-in first (the same as HR's server pick). [automapal-orcie-frontend]
import { describe, expect, it } from "vitest";
import { PROVIDERS } from "../../src/contract";
import { inProviderOrder, signedInFirst } from "../../src/providerOrder";

const p = (id: string, signedIn = true) => ({ id, signedIn });
describe("provider order", () => {
  it("follows the contract's key order whatever order the server sent", () => {
    expect(Object.keys(PROVIDERS).slice(0, 5)).toEqual(["claude", "openai", "openrouter", "deepseek", "gemini"]);
    expect(inProviderOrder([p("gemini"), p("deepseek"), p("openai"), p("claude"), p("openrouter")]).map((x) => x.id)).toEqual(["claude", "openai", "openrouter", "deepseek", "gemini"]);
  });
  it("puts the signed-in ones first, each group in that order, and unknown ids last in their own order", () => {
    expect(signedInFirst([p("claude", false), p("zeta"), p("deepseek"), p("alpha"), p("openai"), p("gemini", false)]).map((x) => x.id))
      .toEqual(["openai", "deepseek", "zeta", "alpha", "claude", "gemini"]);
  });
});
