// #1660 slice 5 [automapal-orcie-be-4]: the SDK's side of `signin.check` (docs/design/d1660-sessions.md §3): `initialize`
// answers api 1.1, a plugin without `signinCheck` answers `{valid: true}`, and one with it is asked.
import { describe, expect, it } from "vitest";
import { PLUGIN_API_VERSION, pluginApiHasSigninCheck } from "@orcie/contract";
import { definePlugin, pluginHarness } from "../src/index.js";

const grants = { ports: {}, net: [], secrets: [], people: [] };

describe("#1660 signin.check in the SDK", () => {
  it("initialize answers the api it speaks, which is 1.1 or later", async () => {
    const h = pluginHarness(definePlugin({}), { pluginId: "p1" });
    await h.start();
    const r = await h.call("initialize", { api: PLUGIN_API_VERSION, pluginId: "p1", grants });
    expect(r).toEqual({ api: PLUGIN_API_VERSION });
    expect(PLUGIN_API_VERSION).toBe("1.2.0");
    expect(pluginApiHasSigninCheck((r as { api?: string }).api)).toBe(true);
  });

  it("answers valid when the plugin has no signinCheck", async () => {
    const h = pluginHarness(definePlugin({}), { pluginId: "p1" });
    await h.start();
    expect(await h.call("signin.check", { id: "sso", personRef: "pr_1", sub: "u1" })).toEqual({ valid: true });
  });

  it("asks signinCheck, and drops a reason the contract doesn't name", async () => {
    const asked: unknown[] = [];
    const h = pluginHarness(definePlugin({
      signinCheck: async (req) => {
        asked.push(req);
        if (req.sub === "gone") return { valid: false, reason: "revoked" };
        if (req.sub === "odd") return { valid: false, reason: "because" as "revoked" };
        return { valid: true };
      },
    }), { pluginId: "p1" });
    await h.start();
    expect(await h.call("signin.check", { id: "sso", personRef: "pr_1", sub: "ok" })).toEqual({ valid: true });
    expect(await h.call("signin.check", { id: "sso", personRef: "pr_1", sub: "gone" })).toEqual({ valid: false, reason: "revoked" });
    expect(await h.call("signin.check", { id: "sso", personRef: "pr_1", sub: "odd" })).toEqual({ valid: false });
    expect(asked).toEqual([
      { id: "sso", personRef: "pr_1", sub: "ok" }, { id: "sso", personRef: "pr_1", sub: "gone" }, { id: "sso", personRef: "pr_1", sub: "odd" },
    ]);
  });

  it("pluginApiHasSigninCheck: only major 1, minor 1 or later", () => {
    for (const v of ["1.1.0", "1.1", "1.2.3", "1.10.0"]) expect(pluginApiHasSigninCheck(v)).toBe(true);
    for (const v of ["1.0.0", "1.0", "2.1.0", "0.9.0", "", "1.x", undefined, 11, null]) expect(pluginApiHasSigninCheck(v)).toBe(false);
  });
});
