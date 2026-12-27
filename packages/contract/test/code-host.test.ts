// [automapal-orcie-be-3] #1017: code hosts as host[:port] or IPv4, and the D73 amendment's GitLab helpers.
import { describe, expect, it } from "vitest";
import { RULES, type VaultEntryViewSudoCheck } from "../gen/rules.js";
import {
  CODE_HOST_DEFAULT_ACCOUNT, CODE_HOST_GITLAB_ACCOUNT, CODE_HOST_PATTERN, GITLAB_SUDO_CHECKS, codeHostDefaultAccount, codeHostSecretOk,
  codeHostSudoScopeOk, codeHostSudoTokenKind, isCodeHost, type GitlabSudoCheck,
} from "../src/vault.js";

const glpat = "glpat-" + "a".repeat(20);
const pat = "github_pat_" + "a".repeat(22);

describe("code host names (#1017)", () => {
  it("is the proto's own pattern", () => {
    expect(RULES["orcie.v1.VaultEntryCreate"].host.pattern).toBe(CODE_HOST_PATTERN.source);
  });
  it("accepts host names, IPv4 addresses and either with a port", () => {
    for (const h of ["github.com", "gitlab.example.com", "git.corp.internal:8443", "10.0.0.5", "192.168.1.20:8080", "0.0.0.0", "255.255.255.255:65535",
      "gitlab.com:1", "a1.b2", "1a.example", "123.example.com"]) expect(isCodeHost(h), h).toBe(true);
  });
  it("refuses everything else", () => {
    for (const h of ["localhost", "GitHub.com", "github.com.", "-a.com", "a-.com", "https://github.com", "github.com/x", "github.com:", "github.com:0",
      "github.com:65536", "github.com:08080", "github.com:99999", "1.2.3", "1.2.3.4.5", "256.1.1.1", "01.2.3.4", "1.2.3.4:", "[::1]", "::1",
      "a b.com", "a.com:80:80", "user@a.com", "", "a".repeat(250) + ".com"]) expect(isCodeHost(h), h).toBe(false);
    for (const h of [undefined, null, 5, {}]) expect(isCodeHost(h)).toBe(false);
  });
});

describe("D73 as amended (#1017)", () => {
  it("lets a GitHub fine-grained token through as it is, a glpat- token on another host only after the check, nothing else", () => {
    expect(codeHostSudoTokenKind("github.com", pat)).toBe("github");
    expect(codeHostSudoTokenKind("gitlab.com", glpat)).toBe("gitlab");
    expect(codeHostSudoTokenKind("10.0.0.5:8443", glpat)).toBe("gitlab");
    expect(codeHostSudoTokenKind("github.com", glpat)).toBeUndefined();
    expect(codeHostSudoTokenKind("github.com", "ghp_" + "a".repeat(36))).toBeUndefined();
    expect(codeHostSudoTokenKind("gitlab.com", "glpat-short")).toBeUndefined();
    expect(codeHostSudoTokenKind("gitea.example.com", "a".repeat(40))).toBeUndefined();
    expect(codeHostSudoTokenKind("gitlab.com", pat)).toBeUndefined();
    expect(codeHostSudoScopeOk("gitlab.com", glpat)).toBe(false); // the static check alone never passes a GitLab token
  });
  it("defaults the user name to oauth2 for a GitLab token, x-access-token otherwise", () => {
    expect(codeHostDefaultAccount(glpat)).toBe(CODE_HOST_GITLAB_ACCOUNT);
    expect(CODE_HOST_GITLAB_ACCOUNT).toBe("oauth2");
    expect(codeHostDefaultAccount(pat)).toBe(CODE_HOST_DEFAULT_ACCOUNT);
    expect(codeHostDefaultAccount("anything-else")).toBe(CODE_HOST_DEFAULT_ACCOUNT);
  });
  it("still asks for a GitHub token on github.com only", () => {
    expect(codeHostSecretOk("github.com", glpat)).toBe(false);
    expect(codeHostSecretOk("gitlab.com", glpat)).toBe(true);
  });
  it("lists the proto's sudo_check values", () => {
    const a: readonly VaultEntryViewSudoCheck[] = GITLAB_SUDO_CHECKS; const b: readonly GitlabSudoCheck[] = [] as VaultEntryViewSudoCheck[];
    expect(a.length + b.length).toBe(13);
    expect([...GITLAB_SUDO_CHECKS]).toEqual(RULES["orcie.v1.VaultEntryView"].sudoCheck.allowed);
  });
});
