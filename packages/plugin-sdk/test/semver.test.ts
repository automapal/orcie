// [automapal-orcie-be]
import { describe, expect, it } from "vitest";
import { apiSatisfies, isSemver, parseApiRange } from "../src/semver.js";

describe("isSemver", () => {
  it.each(["1.0.0", "0.0.1", "10.20.30", "1.0.0-beta.1", "1.0.0-0.3.7", "1.0.0+build.5", "1.0.0-rc.1+b"])("accepts %s", (v) => expect(isSemver(v)).toBe(true));
  it.each(["1", "1.0", "v1.0.0", "01.0.0", "1.00.0", "1.0.0-", "1.0.0-01", "1.0.0 ", " 1.0.0", "1.0.0\n", 1, null])("refuses %s", (v) => expect(isSemver(v)).toBe(false));
});

describe("parseApiRange / apiSatisfies", () => {
  const ok = (r: string, v: string): boolean => apiSatisfies(parseApiRange(r)!, v);
  it("accepts the documented forms and matches them like npm", () => {
    expect(ok("^1", "1.0.0")).toBe(true);
    expect(ok("^1", "1.9.3")).toBe(true);
    expect(ok("^1", "2.0.0")).toBe(false);
    expect(ok("^1.2", "1.1.9")).toBe(false);
    expect(ok("^1.2", "1.2.0")).toBe(true);
    expect(ok("^1.2.3", "1.2.2")).toBe(false);
    expect(ok("^0.2", "0.3.0")).toBe(false);
    expect(ok("^0.0.3", "0.0.4")).toBe(false);
    expect(ok("~1.2", "1.2.9")).toBe(true);
    expect(ok("~1.2.1", "1.3.0")).toBe(false);
    expect(ok("1", "1.4.0")).toBe(true);
    expect(ok("1.x", "1.4.0")).toBe(true);
    expect(ok("1.*", "2.0.0")).toBe(false);
    expect(ok("1.0", "1.0.5")).toBe(true);
    expect(ok("1.0.x", "1.1.0")).toBe(false);
    expect(ok("1.0.0", "1.0.0")).toBe(true);
    expect(ok("1.0.0", "1.0.1")).toBe(false);
  });
  it.each([">=1", "1 || 2", "1.0.0 - 2.0.0", "^1.0.0-beta", "*", "x", "^1.x", "~1", "1.x.3", "^01", "", " ^1", "latest"])("refuses %j", (r) => {
    expect(parseApiRange(r)).toBeUndefined();
  });
});
