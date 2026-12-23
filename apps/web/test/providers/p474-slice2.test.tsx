// @vitest-environment jsdom
// #474 slice 2 web (stubs from be/474-server-2): a turn refused because a provider account is signed out names the agent
// and the account in en and zh-CN, with the sign-in link; agent usage rows name the account that ran. Author: automapal-orcie-fe-4 [automapal-orcie-fe-4].
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MessageItem } from "../../src/MessageItem";
import { UsageSection } from "../../src/UsageSection";
import { usageReportOf, type UsageReport } from "../../src/api";
import type { MessageView } from "../../src/contract";
import type { ProviderAccount } from "../../src/contract";
import { setLocale } from "../../src/i18n";
import { reasonText, signedOutAccountText } from "../../src/noticeReason";
import { systemText } from "../../src/notices";

afterEach(() => { act(() => setLocale("en")); });

const account = (id: string, label: string, providerId = "claude", signedIn = false): ProviderAccount =>
  ({ id, providerId, label, signedIn, kind: "oauth", addedAt: "2026-12-20T00:00:00Z" });

const notice = (extra: Record<string, unknown> = {}) => ({
  conversationId: "c1", seq: 3, senderId: "system", senderName: "System", senderRole: "system",
  text: "Ada cannot answer: its AI provider account is signed out.", createdAt: "2026-12-21T10:00:00Z", attachments: [],
  noticeCode: "provider_signed_out", noticeReason: "turn.provider_signed_out",
  noticeParams: { agent: "Ada", provider: "claude" }, noticeAgentId: "a_ada", ...extra,
}) as unknown as MessageView;

describe("#474 slice 2 signed-out-account notice", () => {
  it("names the agent and the account from the agent's label, in en and zh-CN, with the sign-in action", () => {
    const on = vi.fn();
    const { rerender } = render(<MessageItem message={notice()} showHeader isOwner focused={false} onNoticeAction={on}
      agentName={() => "Ada"} agentAccount={(id) => (id === "a_ada" ? "Work" : undefined)} />);
    const en = "Ada cannot answer: its Claude account Work is signed out.";
    expect(screen.getByText(en)).toBeTruthy();
    const b = screen.getByTestId("notice-action");
    expect(b).toHaveTextContent("Sign in again in Settings");
    expect(b).toHaveAttribute("data-kind", "settings");
    fireEvent.click(b);
    expect(on).toHaveBeenCalledWith({ kind: "settings" });
    expect(screen.queryByText(/AI provider account/)).toBeNull();

    act(() => setLocale("zh-CN"));
    rerender(<MessageItem message={notice()} showHeader isOwner focused={false} onNoticeAction={on}
      agentName={() => "Ada"} agentAccount={(id) => (id === "a_ada" ? "Work" : undefined)} />);
    expect(screen.getByText("Ada 无法回复：它的 Claude 账号 Work 已退出登录。")).toBeTruthy();
    expect(screen.getByTestId("notice-action")).toHaveTextContent("在设置中重新登录");
  });

  it("uses the notice's own account param when the server sends one, and keeps the generic sentence without an account", () => {
    const m = notice({ noticeParams: { agent: "Ada", provider: "claude", account: "Studio" } });
    expect(systemText(m, true)).toBe("Ada cannot answer: its Claude account Studio is signed out.");
    act(() => setLocale("zh-CN"));
    expect(systemText(m, true)).toBe("Ada 无法回复：它的 Claude 账号 Studio 已退出登录。");
    expect(reasonText(m)).toBe("Ada 无法回复：它的 Claude 账号 Studio 已退出登录。");
    expect(signedOutAccountText(m)).toContain("Studio");
    expect(systemText(notice(), true)).toBe("Ada 无法回复：它的 AI 服务商未登录。");
    act(() => setLocale("en"));
    expect(systemText(notice(), true)).toBe("Ada cannot answer: its AI provider account is signed out.");
    expect(systemText(notice(), true, "Work")).toBe("Ada cannot answer: its Claude account Work is signed out.");
  });

  it("in the app, resolves the agent's account label and puts it in the notice", async () => {
    const { App } = await import("../../src/App");
    class FakeES { onmessage = null; onerror = null; onopen = null; constructor(public url: string) { /* */ } close() { /* */ } }
    const providerAccounts = vi.fn(async () => [account("acct_work", "Work")]);
    const api = {
      session: vi.fn(async () => ({ personId: "owner", displayName: "Owner", role: "owner", secondFactorPassed: true, csrfToken: "t" })),
      conversations: vi.fn(async () => [{ id: "room-1", kind: "room", title: "r", unread: 0, lastSeq: 3, lastMessageAt: null }]),
      messages: vi.fn(async () => [notice()]),
      agents: vi.fn(async () => [{ id: "a_ada", name: "Ada", providerId: "claude", providerAccountId: "acct_work", status: "provider_signed_out",
        dmId: "dm-ada", model: "sonnet", kind: "container", workingIn: [], profile: { role: "Writer", description: "", instructions: "", skills: "", startingMemory: "" } }]),
      providerAccounts, people: vi.fn(async () => []), pauseState: vi.fn(async () => ({ paused: false })),
      providers: vi.fn(async () => []), authMethods: vi.fn(async () => ({ google: false })), csrfToken: () => "t", version: vi.fn(async () => undefined),
      roomMembers: vi.fn(async () => ({ agents: [], people: [] })), markRead: vi.fn(async () => undefined),
    } as never;
    window.history.pushState({}, "", "/c/room-1");
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    expect(await screen.findByText("Ada cannot answer: its Claude account Work is signed out.", {}, { timeout: 15_000 })).toBeTruthy();
    expect(providerAccounts).toHaveBeenCalledWith("claude");
  });

  it("in the app, a new message arriving does not reload provider accounts", async () => {
    const { App } = await import("../../src/App");
    class FakeES {
      static last: FakeES | undefined;
      onmessage: ((e: { data: string }) => void) | null = null; onerror = null; onopen = null;
      constructor(public url: string) { FakeES.last = this; }
      close() { /* */ }
      emit(o: unknown) { this.onmessage?.({ data: JSON.stringify(o) }); }
    }
    const providerAccounts = vi.fn(async () => [account("acct_work", "Work")]);
    const agents = vi.fn(async () => [{ id: "a_ada", name: "Ada", providerId: "claude", providerAccountId: "acct_work", status: "provider_signed_out",
      dmId: "dm-ada", model: "sonnet", kind: "container", workingIn: [], profile: { role: "Writer", description: "", instructions: "", skills: "", startingMemory: "" } }]);
    const api = {
      session: vi.fn(async () => ({ personId: "owner", displayName: "Owner", role: "owner", secondFactorPassed: true, csrfToken: "t" })),
      conversations: vi.fn(async () => [{ id: "room-1", kind: "room", title: "r", unread: 0, lastSeq: 3, lastMessageAt: null }]),
      messages: vi.fn(async () => [notice()]),
      agents, providerAccounts, people: vi.fn(async () => []), pauseState: vi.fn(async () => ({ paused: false })),
      providers: vi.fn(async () => []), authMethods: vi.fn(async () => ({ google: false })), csrfToken: () => "t", version: vi.fn(async () => undefined),
      roomMembers: vi.fn(async () => ({ agents: [], people: [] })), markRead: vi.fn(async () => undefined),
    } as never;
    window.history.pushState({}, "", "/c/room-1");
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    expect(await screen.findByText("Ada cannot answer: its Claude account Work is signed out.", {}, { timeout: 15_000 })).toBeTruthy();
    expect(providerAccounts).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(FakeES.last).toBeDefined());
    await act(async () => { FakeES.last!.emit({ id: 4, type: "message", message: {
      conversationId: "room-1", seq: 4, senderId: "owner", senderName: "Owner", senderRole: "owner", text: "hello", createdAt: "2026-12-21T10:01:00Z", attachments: [] } }); });
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(providerAccounts).toHaveBeenCalledTimes(1);
  });

  it("in the app, does not fetch provider accounts when no signed-out-account notice is shown", async () => {
    const { App } = await import("../../src/App");
    class FakeES { onmessage = null; onerror = null; onopen = null; constructor(public url: string) { /* */ } close() { /* */ } }
    const providerAccounts = vi.fn(async () => [account("acct_work", "Work")]);
    const agents = vi.fn(async () => [{ id: "a_ada", name: "Ada", providerId: "claude", providerAccountId: "default", status: "idle",
      dmId: "dm-ada", model: "sonnet", kind: "container", workingIn: [], profile: { role: "Writer", description: "", instructions: "", skills: "", startingMemory: "" } }]);
    const api = {
      session: vi.fn(async () => ({ personId: "owner", displayName: "Owner", role: "owner", secondFactorPassed: true, csrfToken: "t" })),
      conversations: vi.fn(async () => [{ id: "room-1", kind: "room", title: "r", unread: 0, lastSeq: 0, lastMessageAt: null }]),
      messages: vi.fn(async () => []),
      agents, providerAccounts, people: vi.fn(async () => []), pauseState: vi.fn(async () => ({ paused: false })),
      providers: vi.fn(async () => []), authMethods: vi.fn(async () => ({ google: false })), csrfToken: () => "t", version: vi.fn(async () => undefined),
      roomMembers: vi.fn(async () => ({ agents: [], people: [] })), markRead: vi.fn(async () => undefined),
    } as never;
    window.history.pushState({}, "", "/c/room-1");
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    await waitFor(() => expect(agents).toHaveBeenCalled());
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(providerAccounts).not.toHaveBeenCalled();
  });
})

const line = (key: string, name: string, extra: Record<string, unknown> = {}) => ({
  key, name, turns: 1, inputTokens: 10, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 5,
  legacyTokens: 15, pricedTokens: 15, estTurns: 0, included: true, ...extra,
});

describe("#474 slice 2 usage rows", () => {
  it("reads providerAccountId and ranProviderId only on agent rows, dropping bad values", () => {
    const r = usageReportOf({ pricesDate: "2026-12-14",
      people: [{ ...line("p_mia", "Mia"), ranProviderId: "claude", providerAccountId: "acct_work" }],
      agents: [
        { ...line("ada", "Ada"), ranProviderId: "claude", providerAccountId: "acct_work" },
        { ...line("bo", "Bo"), ranProviderId: "bad\nid", providerAccountId: 7 },
      ],
      pairs: [] }, "today");
    expect(r.people[0]).not.toHaveProperty("providerAccountId");
    expect(r.people[0]).not.toHaveProperty("ranProviderId");
    expect(r.agents[0]).toMatchObject({ key: "ada", ranProviderId: "claude", providerAccountId: "acct_work" });
    expect(r.agents[1]).not.toHaveProperty("providerAccountId");
    expect(r.agents[1]).not.toHaveProperty("ranProviderId");
  });

  it("shows the account label from /api/providers/:id/accounts under the agent row in en and zh-CN", async () => {
    const report: UsageReport = { range: "today", pricesDate: "2026-12-14",
      people: [line("p_mia", "Mia")],
      agents: [
        { ...line("ada", "Ada"), ranProviderId: "claude", providerAccountId: "acct_work" },
        { ...line("bo", "Bo"), ranProviderId: "claude", providerAccountId: "default" },
      ], pairs: [] };
    const providerAccounts = vi.fn(async () => [account("default", "Default", "claude", true), account("acct_work", "Work")]);
    const api = { usage: vi.fn(async () => report), providerAccounts };
    render(<UsageSection api={api as never} onSignedOut={() => undefined} />);
    await waitFor(() => expect(screen.getAllByTestId("usage-account").map((n) => n.textContent)).toEqual(["Account: Work", "Account: Default"]));
    expect(providerAccounts).toHaveBeenCalledTimes(1);
    expect(providerAccounts).toHaveBeenCalledWith("claude");
    expect(screen.getByTestId("usage-people-row")).not.toHaveTextContent("Account:");

    act(() => setLocale("zh-CN"));
    render(<UsageSection api={api as never} onSignedOut={() => undefined} />);
    await waitFor(() => expect(screen.getAllByTestId("usage-account")[0]).toHaveTextContent("账号：Work"));
  });

  it("falls back to the account id when the accounts route is absent or fails", async () => {
    const report: UsageReport = { range: "today", pricesDate: "2026-12-14", people: [],
      agents: [{ ...line("ada", "Ada"), ranProviderId: "claude", providerAccountId: "acct_9f2a" }], pairs: [] };
    render(<UsageSection api={{ usage: async () => report } as never} onSignedOut={() => undefined} />);
    expect(await screen.findByTestId("usage-account")).toHaveTextContent("Account: acct_9f2a");
  });
});
