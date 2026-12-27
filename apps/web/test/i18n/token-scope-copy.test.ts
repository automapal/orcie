// Lead #5378 (after PR 1246): every sudo token hint says what tokenScope says: limited to the repositories the agent
// needs, one or several but never all, not "one repository". Lead #5388 (after PR 1247): GitLab entries have their own hints
// (codehostSudoGitlab, share.hintGitlab, gitlab.guide), so only token.warn, shown for every code-host token, names GitLab. [automapal-orcie-fe-2]
import { describe, expect, it } from "vitest";
import en from "../../src/i18n/en.json";
import zh from "../../src/i18n/zh-CN.json";

const E = en as unknown as Record<string, string>;
const Z = zh as unknown as Record<string, string>;
const KEYS = ["passwords.codehost.guide", "passwords.codehostSudo", "passwords.share.hint", "settings.agents.token.warn"];
// AgentsSudoSection lists every code-host token, GitHub or GitLab, under the same warning.
const BOTH_HOSTS = ["settings.agents.token.warn"];
const GITHUB_ONLY = KEYS.filter((k) => !BOTH_HOSTS.includes(k));
const GITLAB_ONLY = ["passwords.codehostSudoGitlab", "passwords.share.hintGitlab"];

describe("sudo token hints match tokenScope", () => {
  it.each(KEYS)("%s: the repositories it needs, one or several, never all", (k) => {
    expect(E[k]).not.toMatch(/one repository/i);
    expect(E[k]).toMatch(/repositories it needs/);
    expect(E[k]).toMatch(/one or several/);
    expect(E[k]).toMatch(/never all/);
    expect(E[k]).toContain("Only select repositories");
    expect(Z[k]).not.toContain("一个仓库");
    expect(Z[k]).toMatch(/它(所需|需要的)仓库/);
    expect(Z[k]).toContain("一个或多个都可以");
    expect(Z[k]).toContain("不要选全部");
    expect(Z[k]).toContain("Only select repositories");
  });
  it.each(BOTH_HOSTS)("%s: on GitLab, a project or group access token", (k) => {
    expect(E[k]).toMatch(/GitLab[^.]*project or group access token/);
    expect(Z[k]).toMatch(/GitLab[^。]*项目或群组访问令牌/);
  });
  it.each(GITHUB_ONLY)("%s: GitHub only, so no GitLab advice", (k) => {
    expect(E[k]).not.toMatch(/GitLab/);
    expect(Z[k]).not.toMatch(/GitLab/);
  });
  it.each(GITLAB_ONLY)("%s: no \"one repository\" either", (k) => {
    expect(E[k]).not.toMatch(/one repository/i);
    expect(Z[k]).not.toContain("一个仓库");
  });
});
