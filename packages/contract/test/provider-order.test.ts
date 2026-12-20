// PROVIDER_ORDER and firstSignedIn: the one order a default provider is picked in (D148). [automapal-orcie-frontend]
import { describe, expect, it } from "vitest";
import { PROVIDERS, PROVIDER_ORDER, firstSignedIn } from "../src/providers.js";

describe("PROVIDER_ORDER", () => {
  it("is the key order of PROVIDERS", () => {
    expect(PROVIDER_ORDER).toEqual(Object.keys(PROVIDERS));
    expect(PROVIDER_ORDER.slice(0, 5)).toEqual(["claude", "openai", "openrouter", "deepseek", "gemini"]);
  });
});
describe("firstSignedIn", () => {
  it("takes a list and returns the first in PROVIDER_ORDER, whatever order the list is in", () => {
    expect(firstSignedIn(["gemini", "deepseek"])).toBe("deepseek");
    expect(firstSignedIn(["gemini", "claude"])).toBe("claude");
  });
  it("takes a predicate too", () => {
    expect(firstSignedIn((id) => id === "openai" || id === "gemini")).toBe("openai");
  });
  it("is undefined when none is signed in or the ids are unknown", () => {
    expect(firstSignedIn([])).toBeUndefined();
    expect(firstSignedIn(() => false)).toBeUndefined();
    expect(firstSignedIn(["nope"])).toBeUndefined();
  });
});
