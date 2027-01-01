// #1632 (d1632 §2-§4) [automapal-orcie-be-3]: the SDK's signin.complete reply types and refusal helper.
import { describe, expect, it } from "vitest";
import { PLUGIN_API_VERSION, SIGNIN_REFUSAL_CODE, signinRefusal, type SigninCompleteResult, type SigninIdentity } from "../src/index.js";

describe("#1632 signin.complete in the SDK", () => {
  it("api 1.2 types the identity with tenant and groups, and a 1.1 reply still fits", () => {
    expect(PLUGIN_API_VERSION).toBe("1.2.0");
    const full: SigninIdentity = { sub: "u-1", tenant: "t1", email: "ann@acme.example", name: "Ann", groups: ["Staff"] };
    const old: SigninCompleteResult = { sub: "u-1", email: "ann@acme.example" };
    expect([full.tenant, full.groups, old]).toEqual(["t1", ["Staff"], { sub: "u-1", email: "ann@acme.example" }]);
  });

  it("signinRefusal builds {error, message?} and throws on a code the host would read as bad_reply", () => {
    expect(signinRefusal("no_access")).toEqual({ error: "no_access" });
    expect(signinRefusal("no_access", { en: "Ask IT", "zh-CN": "请联系 IT" })).toEqual({ error: "no_access", message: { en: "Ask IT", "zh-CN": "请联系 IT" } });
    for (const bad of ["", "No_access", "1x", "no-access", "a".repeat(33)]) expect(() => signinRefusal(bad)).toThrow(/not a refusal code/);
    // The same rule the host applies (packages/server plugin-routes.ts REFUSAL_CODE).
    expect(SIGNIN_REFUSAL_CODE.source).toBe("^[a-z][a-z0-9_]{0,31}$");
  });
});
