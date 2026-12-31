// #1794 slice 1 [automapal-orcie-be-2]: orcie.fetch keeps body: string for a plain fetch, and a saveTo fetch answers size, no body.
import { describe, expectTypeOf, it } from "vitest";
import type { PluginFetchBodyResult, PluginFetchSaveResult } from "@orcie/contract";
import type { Orcie } from "../src/runtime.js";

describe("orcie.fetch types (d1794 §3.2, §6)", () => {
  it("answers each request shape with its own result", () => {
    // Checked by tsc only: the function is never called, so no fetch runs.
    const shapes = (f: Orcie["fetch"]) => {
      expectTypeOf(f({ url: "u", method: "GET" })).resolves.toEqualTypeOf<PluginFetchBodyResult>();
      expectTypeOf(f({ url: "u", method: "POST", body: "{}" })).resolves.toMatchTypeOf<{ body: string }>();
      expectTypeOf(f({ url: "u", method: "PUT", bodyFile: "f" })).resolves.toEqualTypeOf<PluginFetchBodyResult>();
      expectTypeOf(f({ url: "u", method: "GET", saveTo: "s" })).resolves.toEqualTypeOf<PluginFetchSaveResult>();
      expectTypeOf(f({ url: "u", method: "GET", saveTo: "s" })).resolves.toMatchTypeOf<{ size: number }>();
    };
    expectTypeOf(shapes).toBeFunction();
  });
});
