// #463: reducedMotion() reads the system setting; a browser without matchMedia counts as no preference. Author: automapal-orcie-fe-3.
import { afterEach, describe, expect, it, vi } from "vitest";
import { reducedMotion } from "../../src/motion";

afterEach(() => { vi.unstubAllGlobals(); });
describe("reducedMotion", () => {
  it("follows prefers-reduced-motion", () => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: q === "(prefers-reduced-motion: reduce)" }));
    expect(reducedMotion()).toBe(true);
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    expect(reducedMotion()).toBe(false);
    vi.stubGlobal("matchMedia", undefined);
    expect(reducedMotion()).toBe(false);
  });
});
