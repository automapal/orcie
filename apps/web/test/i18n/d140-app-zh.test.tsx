// D140 (#189): App's own words in 简体中文: the not-found page, the recovery-codes warning, an empty room, and the helpers
// that write flashes and refusals. English stays word for word; room titles and the orcie 2fa-reset command stay as they are.
// The guard in d140-i18n.test.tsx (CONVERTED) fails on new hard-coded words. Author: automapal-orcie-fe-3.
import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App, deliveryErrorText, roomPickable } from "../../src/App";
import { ApiError, type Api } from "../../src/api";
import { setLocale } from "../../src/i18n";

class FakeES {
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onopen: (() => void) | null = null;
  constructor(public url: string) { /* */ }
  close() { /* */ }
}
afterEach(() => { act(() => setLocale("en")); localStorage.clear(); window.history.pushState({}, "", "/"); });
const session = { personId: "owner", displayName: "Owner", role: "owner", secondFactorPassed: true, csrfToken: "t" };
const convs = [{ id: "room1", kind: "room", title: "Team", unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: [] }];
const fakeApi = () => ({
  session: vi.fn(async () => session), conversations: vi.fn(async () => convs), messages: vi.fn(async () => []),
  hirePlan: vi.fn(async () => undefined), providers: vi.fn(async () => [{ id: "fake", label: "Echo", signedIn: true }]),
  agents: vi.fn(async () => []), authMethods: vi.fn(async () => ({ google: false })), csrfToken: () => "t",
  version: vi.fn(async () => ({ version: "0.0.53", build: "0d41ba1" })),
}) as unknown as Api;
const app = (path: string, extra: Record<string, unknown> = {}) => {
  window.history.pushState({}, "", path);
  return render(<App api={fakeApi()} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} {...extra} />);
};

describe("D140 App in zh-CN", () => {
  it("the not-found page and the recovery-codes warning are in Chinese; the command stays", async () => {
    act(() => setLocale("zh-CN"));
    app("/c/nope", { twoFactor: { enrolled: true, recoveryCodesLeft: 1 } });
    expect(await screen.findByTestId("unknown-conversation")).toHaveTextContent("找不到这个对话。");
    expect(screen.getByTestId("unknown-home")).toHaveTextContent("前往首页");
    expect(screen.getByTestId("recovery-low")).toHaveTextContent("只剩 1 个恢复码。 如果手机丢失，请在运行 Orcie 的电脑上运行 orcie 2fa-reset（服务器安装：sudo orcie 2fa-reset） 并重新设置两步验证以获得新的恢复码。");
  });

  it("an empty room's first line is in Chinese; the room title stays", async () => {
    act(() => setLocale("zh-CN"));
    app("/c/room1");
    await waitFor(() => expect(screen.getByText(/#Team 里还没有智能体。/)).toBeInTheDocument());
  });

  it("the delivery refusals and a laid-off member's name are in Chinese", () => {
    act(() => setLocale("zh-CN"));
    expect(deliveryErrorText(new ApiError(409, "not_failed"))).toBe("它已不再是失败状态，所以没有可删除的内容。");
    expect(deliveryErrorText(new ApiError(429))).toBe("请等几秒钟后重试。");
    expect(roomPickable({ memberIds: ["a_gone"] }, [])).toEqual([{ id: "a_gone", name: "已解雇的智能体（a_gone）", status: "stopped", role: "（已解雇）" }]);
  });

  it("English is unchanged, word for word", async () => {
    app("/c/nope", { twoFactor: { enrolled: true, recoveryCodesLeft: 2 } });
    expect(await screen.findByTestId("unknown-conversation")).toHaveTextContent("That conversation could not be found.");
    expect(screen.getByTestId("recovery-low").textContent).toBe("Only 2 recovery codes left. If you lose your phone, run orcie 2fa-reset (on a server install: sudo orcie 2fa-reset) on the computer running Orcie and set up two-factor again for new codes.");
    expect(deliveryErrorText(new Error("x"))).toBe("That didn't work. Try again.");
    expect(roomPickable({ memberIds: ["a_gone"] }, [])[0]).toMatchObject({ name: "Laid-off agent (a_gone)", role: "(laid off)" });
  });
});
