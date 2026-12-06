import { describe, expect, it } from "vitest";
import { checkName, NAME_RESERVED } from "../src/names.js";

describe("name rules", () => {
  it("accepts one lowercase DNS label of 3 to 32 characters", () => {
    for (const n of ["steven", "a1b", "my-orcie", "x".repeat(32), "123"]) expect(checkName(n)).toBe("ok");
  });
  it("refuses bad shapes as name_invalid", () => {
    for (const n of ["ab", "x".repeat(33), "-abc", "abc-", "Steven", "a.b.c", "a b", "ab_c", "xn--abc", "ab--c".replace("ab--c", "ab--cd"), "é-é-é", "", "steven.", "a/b"])
      expect(checkName(n), n).toBe("name_invalid");
    for (const n of [undefined, null, 5, {}, ["abc"]]) expect(checkName(n)).toBe("name_invalid");
  });
  it("refuses every reserved name", () => {
    for (const n of NAME_RESERVED) if (n.length >= 3) expect(checkName(n), n).toBe("name_reserved");
    for (const n of ["www", "api", "approve", "admin", "cloud", "relay", "mail"]) expect(checkName(n)).toBe("name_reserved");
  });
});
