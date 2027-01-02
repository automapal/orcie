// D140: the People page (with its invites and invite links) and the Passwords page in Simplified Chinese.
// Author: automapal-frontend-dev.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type Api, type InviteLinkRow, type InviteRow } from "../../src/api";
import type { PersonView, SessionView, VaultEntryView } from "../../src/contract";
import { setLocale } from "../../src/i18n";
import { LINK_TEXT, roomsWord, usesLine } from "../../src/InviteLinks";
import { managesLine, PeoplePage } from "../../src/PeoplePage";
import type { GrantAgent } from "../../src/GrantsPicker";
import { codeHostWho, PasswordsPage, vaultErrorText, type VaultAgent } from "../../src/PasswordsPage";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

const AT = "2026-12-04T10:00:00Z";
const person = (id: string, over: Partial<PersonView> = {}): PersonView => ({ id, displayName: id, email: `${id}@example.com`, state: "approved", role: "member", createdAt: AT, googleLinked: true, ...over } as PersonView);
const session = (id: string, personId: string, over: Partial<SessionView> = {}): SessionView => ({ id, personId, createdAt: AT, lastUsedAt: AT, current: false, secondFactorPassed: true, ...over } as SessionView);
const future = new Date(Date.now() + 6 * 86_400_000).toISOString();

describe("D140 People page in Chinese", () => {
  const api = {
    firstOwner: true,
    people: vi.fn(async () => [person("owner", { role: "owner", displayName: "Lin" }), person("mia", { state: "pending" }), person("bo", { googleLinked: false, manages: { agents: ["a"], via: [] } })]),
    sessions: vi.fn(async () => [session("s1", "owner", { current: true }), session("s2", "bo", { secondFactorPassed: false })]),
    invites: vi.fn(async () => [{ id: "i1", email: "kim@example.com", status: "open", expiresAt: future } as InviteRow]),
    inviteLinks: vi.fn(async () => [{ id: "l1", uses: 10, used: 3, expiresAt: future, letInWithoutAsking: false, role: "viewer", rooms: [] } as InviteLinkRow]),
  } as unknown as Api;

  it("heading, lead, rows, invites, invite links and sign-ins", async () => {
    act(() => setLocale("zh-CN"));
    render(<PeoplePage api={api} onSignedOut={() => undefined} onBack={() => undefined} onOpenNeeds={() => undefined} rooms={[]} agents={[{ id: "a", name: "Ada" } as GrantAgent]} />);
    expect(await screen.findByTestId("people-pending-note")).toHaveTextContent("有 1 位成员在等待你的批准。");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("成员");
    expect(screen.getByTestId("back").getAttribute("aria-label")).toBe("返回对话");
    expect(screen.getAllByTestId("person-role").map((e) => e.textContent)).toEqual(["所有者", "成员", "成员"]);
    expect(screen.getByTestId("person-answer").textContent).toBe("在“待你处理”中回复");
    // D125: the row still says what a member manages (lead #9600).
    expect(screen.getByTestId("person-manages").textContent).toBe("管理 1 个智能体：Ada。可以给它们发消息。可在组织结构图的“汇报给”中更改。");
    expect(screen.getAllByTestId("person-rooms")[0]!.textContent).toBe("暂无房间");
    expect(screen.getByTestId("person-reset").textContent).toBe("密码重置链接");
    expect(screen.getAllByTestId("person-disable")[0]!.textContent).toBe("停用");
    expect(screen.getByRole("heading", { name: "登录" })).toBeTruthy();
    expect(screen.getAllByTestId("session-revoke")[0]!.textContent).toBe("结束登录");
    // #190 [automapal-orcie-fe-3]: label then full-width colon, so a Chinese time ("刚刚") gets no stray space before it.
    expect(screen.getAllByTestId("session-row")[0]!.querySelector(".admin-sub")!.textContent).toMatch(/^登录：[^ ]+ · 最近使用：[^ ]/);
    expect(screen.getByText("此浏览器")).toBeTruthy();
    // Invites and invite links, which render on this page.
    expect(await screen.findByTestId("invite-status")).toHaveTextContent("未使用");
    expect(screen.getByTestId("invite-new").textContent).toBe("邀请某人…");
    expect(screen.getByTestId("invite-revoke").textContent).toBe("撤销…");
    expect(await screen.findByTestId("link-uses-text")).toHaveTextContent("已使用 3/10");
    expect(screen.getByTestId("link-state").textContent).toBe("有效");
    expect(screen.getByTestId("invite-links").getAttribute("aria-label")).toBe("邀请链接");
    expect(screen.getByTestId("link-role").textContent).toBe("成员");
    expect(screen.getByTestId("invite-links")).toHaveTextContent("由你逐个准入");
    fireEvent.click(screen.getByTestId("link-new"));
    expect(screen.getByTestId("link-form")).toHaveTextContent("谁可以使用");
    expect(screen.getByTestId("link-uses").getAttribute("aria-label")).toBe("人数");
    expect(screen.getByTestId("link-days").querySelector("option")?.textContent).toBe("1 天");
    expect(screen.getByTestId("link-create").textContent).toBe("生成链接");
    act(() => setLocale("en"));
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("People");
    expect(screen.getByTestId("link-create").textContent).toBe("Make the link");
  });

  it("the helpers read the current language", () => {
    act(() => setLocale("zh-CN"));
    expect(managesLine(["a", "b"], [{ id: "a", name: "Ada" }, { id: "b", name: "Bo" }])).toBe("管理 2 个智能体：Ada、Bo。可以给它们发消息。可在组织结构图的“汇报给”中更改。");
    expect(usesLine({ uses: 1, used: 0 })).toBe("单次使用");
    expect(roomsWord(3)).toBe("3 个房间");
    expect(LINK_TEXT.once).toBe("请现在复制：你不会再看到这个链接。任何拿到它的人都可以使用，直到用完、过期或被你撤销。");
  });
});

describe("D140 Passwords page in Chinese", () => {
  const entry = (service: string, over: Partial<VaultEntryView> = {}): VaultEntryView =>
    ({ id: `v_${service}00000000`, service, account: `${service}@example.com`, grantedTo: [], short: false, createdAt: AT, updatedAt: AT, kind: "login", grantPrefixes: [], excludePrefixes: [], ...over }) as VaultEntryView;
  const AGENTS: VaultAgent[] = [{ id: "a_ada", name: "Ada", external: false }, { id: "a_ext", name: "Remote", external: true }, { id: "a_con", name: "Link", external: false, connected: true }];

  it("the empty page, then the Add form", async () => {
    act(() => setLocale("zh-CN"));
    render(<PasswordsPage api={{ vaultList: vi.fn(async () => []) } as unknown as Api} agents={AGENTS} agentsUse={false} onSignedOut={() => undefined} onBack={() => undefined} />);
    expect(await screen.findByTestId("vault-empty")).toHaveTextContent("还没有密码");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("密码");
    expect(screen.getByTestId("back").getAttribute("aria-label")).toBe("返回");
    expect(screen.getByTestId("vault-off")).toHaveTextContent("智能体暂时还不能使用密码");
    expect(screen.getByTestId("vault-add-codehost").textContent).toBe("添加代码托管令牌");
    fireEvent.click(screen.getByTestId("vault-add"));
    expect(screen.getByTestId("vault-form-new")).toHaveTextContent("登录网站（必填）");
    expect(screen.getByTestId("vault-new-secret-hint")).toHaveTextContent("只能把 8 个字符或更长的密码交给智能体。");
    expect(screen.getByTestId("vault-new-cancel").textContent).toBe("取消");
    expect(screen.getByTestId("vault-new-account").getAttribute("placeholder")).toBe("you@example.com");
  });

  it("a row, its panel, the grants and the delete step", async () => {
    act(() => setLocale("zh-CN"));
    const api = { vaultList: vi.fn(async () => [entry("github", { url: "https://github.com/login", grantedTo: ["a_ada"] })]) } as unknown as Api;
    render(<PasswordsPage api={api} agents={AGENTS} agentsUse onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("vault-who-github")).toHaveTextContent("使用者：Ada。");
    expect(screen.getByTestId("vault-search").getAttribute("placeholder")).toBe("按网站、账户或智能体搜索");
    fireEvent.click(screen.getByTestId("vault-open-github"));
    expect(screen.getByTestId("vault-panel-github")).toHaveTextContent("登录网站：https://github.com/login");
    expect(screen.getByTestId("vault-git-hint-github")).toHaveTextContent("这个密码用于在网页上登录");
    expect(screen.getByTestId("vault-grants-github")).toHaveTextContent("可以使用的智能体");
    expect(screen.getByTestId("vault-grants-github")).toHaveTextContent("已连接的智能体不能获得密码。");
    expect(screen.getByTestId("vault-external-github-Remote")).toHaveTextContent("仅限宽松模式");
    expect(screen.getByTestId("vault-edit-github").textContent).toBe("编辑");
    fireEvent.click(screen.getByTestId("vault-remove-github"));
    expect(screen.getByTestId("vault-remove-ask-github").getAttribute("aria-label")).toBe("删除 github？");
    expect(screen.getByTestId("vault-remove-ask-github")).toHaveTextContent("删除 github 的密码？正在使用它的智能体也会失去它。此操作无法撤销。");
  });

  it("#455: an agent with sudo is tagged 管理员（sudo） in the grant list and can still be given the password [automapal-orcie-frontend]", async () => {
    act(() => setLocale("zh-CN"));
    const api = { vaultList: vi.fn(async () => [entry("mail", { url: "https://mail.example/" })]) } as unknown as Api;
    render(<PasswordsPage api={api} agents={[...AGENTS, { id: "a_root", name: "Root", external: false, sudo: true }]} agentsUse onSignedOut={() => undefined} />);
    fireEvent.click(await screen.findByTestId("vault-open-mail"));
    expect(screen.getByTestId("vault-sudo-mail-Root").textContent?.trim()).toBe("管理员（sudo）");
    expect(screen.queryByTestId("vault-sudo-mail-Ada")).toBeNull();
    expect(screen.getByTestId("vault-grant-mail-Root")).not.toBeDisabled();
  });

  it("refusals and the code-host line follow the language", () => {
    act(() => setLocale("zh-CN"));
    expect(vaultErrorText(new ApiError(409, "duplicate_service"), "github")).toBe("你已经保存了名为“github”的密码。请改为修改那一个，或换一个名称。");
    expect(codeHostWho(entry("gh", { kind: "code_host", grantPrefixes: ["dev-"], excludePrefixes: ["intern-"] } as Partial<VaultEntryView>), ["Ada"]))
      .toBe("已给 Ada和名称以 “dev-” 开头的智能体。 绝不给名称以 “intern-” 开头的智能体。");
  });
});
