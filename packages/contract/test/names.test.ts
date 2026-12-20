import { describe, expect, it } from "vitest";
import { checkName, NAME_RESERVED } from "../src/names.js";

describe("name rules", () => {
  it("accepts one lowercase DNS label of 3 to 32 characters", () => {
    for (const n of ["alpha", "a1b", "my-orcie", "x".repeat(32), "123"]) expect(checkName(n)).toBe("ok");
  });
  it("refuses bad shapes as name_invalid", () => {
    for (const n of ["ab", "x".repeat(33), "-abc", "abc-", "Alpha", "a.b.c", "a b", "ab_c", "xn--abc", "ab--c".replace("ab--c", "ab--cd"), "é-é-é", "", "alpha.", "a/b"])
      expect(checkName(n), n).toBe("name_invalid");
    for (const n of [undefined, null, 5, {}, ["abc"]]) expect(checkName(n)).toBe("name_invalid");
  });
  it("refuses every reserved name", () => {
    for (const n of NAME_RESERVED) if (n.length >= 3) expect(checkName(n), n).toBe("name_reserved");
    for (const n of ["www", "api", "approve", "admin", "cloud", "relay", "mail"]) expect(checkName(n)).toBe("name_reserved");
  });
});

import { parseOrcieIdentifier } from "../src/names.js";
describe("parseOrcieIdentifier (C4 r2: matched strictly before any fetch)", () => {
  it("accepts exactly <name>.user.orcie.automapal.com and returns the name", () => {
    expect(parseOrcieIdentifier("alice.user.orcie.automapal.com")).toBe("alice");
    expect(parseOrcieIdentifier("a-b-c1.user.orcie.automapal.com")).toBe("a-b-c1");
  });
  it.each([
    "alice", "Alice.user.orcie.automapal.com", " alice.user.orcie.automapal.com", "alice.user.orcie.automapal.com ", "alice.user.orcie.automapal.com.",
    "https://alice.user.orcie.automapal.com", "alice.user.orcie.automapal.com/x", "alice@user.orcie.automapal.com", "alice.user.orcie.automapal.com.evil.test",
    "evil.alice.user.orcie.automapal.com", "x.user.orcie.automapal.com", "-ab.user.orcie.automapal.com", "ab--cd.user.orcie.automapal.com",
    "admin.user.orcie.automapal.com", ".user.orcie.automapal.com", "alice.user.orcie.automapal.com:443", "alice.USER.orcie.automapal.com", "",
  ])("refuses %j", (s) => { expect(parseOrcieIdentifier(s)).toBeUndefined(); });
  it("refuses a non-string", () => { expect(parseOrcieIdentifier(5)).toBeUndefined(); expect(parseOrcieIdentifier(undefined)).toBeUndefined(); });
});
