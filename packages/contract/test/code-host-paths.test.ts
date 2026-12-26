// [automapal-orcie-be-4] #1704: the repository path that picks one of several code-host tokens for a host.
import { describe, expect, it } from "vitest";
import { RULES } from "../gen/rules.js";
import { CODE_HOST_REPO_SCOPE_PATTERN, codeHostPathMatch, codeHostRepoPath } from "../src/vault.js";

describe("code-host repository paths (#1704)", () => {
  it("normalises git's path: lower case, no .git, no trailing slash", () => {
    expect(codeHostRepoPath("Acme/App.git")).toBe("acme/app");
    expect(codeHostRepoPath("group/sub/repo/")).toBe("group/sub/repo");
    expect(codeHostRepoPath("acme")).toBe("acme");
  });
  it("refuses anything but a plain path", () => {
    for (const bad of [undefined, 7, "", "/abs", "a//b", "../etc", "a/./b", "a b", "a?b", "a\\b", "%2e/x", "x".repeat(101), Array(21).fill("a").join("/"), "a/".repeat(600)])
      expect(codeHostRepoPath(bad)).toBeUndefined();
  });
  it("matches whole segments and returns how many the entry covers; an entry with no path covers any", () => {
    expect(codeHostPathMatch("acme", "acme/app")).toBe(1);
    expect(codeHostPathMatch("Acme/App", "acme/app")).toBe(2);
    expect(codeHostPathMatch("acme/app", "acme/app/sub")).toBe(2);
    expect(codeHostPathMatch("acme/app", "acme/application")).toBe(-1);
    expect(codeHostPathMatch("acme", "acmeco/x")).toBe(-1);
    expect(codeHostPathMatch("acme/app", "acme")).toBe(-1);
    expect(codeHostPathMatch(undefined, "anything/at/all")).toBe(0);
  });
  it("uses the proto's repo_scope pattern", () => {
    expect(CODE_HOST_REPO_SCOPE_PATTERN.source).toBe(new RegExp(RULES["orcie.v1.VaultEntryView"].repoScope.pattern).source);
  });
});
