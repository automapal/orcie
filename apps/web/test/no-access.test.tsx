// @vitest-environment jsdom
// Commander (resume plan, item 3): a refused or failed first load never sits on "Loading…".
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
import { Api, ApiError } from "../src/api";
import { SETUP_TWO_STEP_TEXT } from "../src/SignedOut";
import { setLocale } from "../src/i18n";

class FakeES { static last: FakeES | undefined; onmessage = null; onerror = null; onopen = null; constructor(public url: string) { FakeES.last = this; } close() { /* */ } }
afterEach(() => { FakeES.last = undefined; });
const base = { personId: "p1", displayName: "Sam", role: "owner", secondFactorPassed: true, csrfToken: "t" };

function fakeApi(conversations: () => Promise<unknown>) {
  return {
    session: vi.fn(async () => base),
    conversations: vi.fn(conversations),
    messages: vi.fn(async () => []), agents: vi.fn(async () => []), people: vi.fn(async () => []),
    pauseState: vi.fn(async () => ({ paused: false })), providers: vi.fn(async () => []), authMethods: vi.fn(async () => ({ google: false })),
    csrfToken: () => "t", version: vi.fn(async () => undefined),
    logout: vi.fn(async () => undefined),
  } as unknown as Api & { conversations: ReturnType<typeof vi.fn>; logout: ReturnType<typeof vi.fn> };
}

describe("first load refused or failed", () => {
  it.each([
    ["denied", "The owner of"],
    ["pending", "waiting for the owner of"],
    [undefined, "can't open"],
  ])("a 403 (%s) shows No access with Sign out, not Loading", async (code, words) => {
    const api = fakeApi(async () => { throw new ApiError(403, code); });
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    expect(await screen.findByTestId("no-access")).toBeTruthy();
    expect(screen.getByRole("heading").textContent).toBe("No access");
    expect(screen.getByTestId("no-access-lead").textContent).toContain(words);
    expect(screen.queryByText("Loading…")).toBeNull();
    fireEvent.click(screen.getByTestId("no-access-signout"));
    await waitFor(() => expect(api.logout).toHaveBeenCalled());
    expect(await screen.findByTestId("signed-out")).toBeTruthy();
  });
  it("2fa_required stays the two-step screen's: no No access", async () => {
    const api = fakeApi(async () => { throw new ApiError(403, "2fa_required"); });
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    await waitFor(() => expect(api.conversations).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId("no-access")).toBeNull();
  });
  it("2fa_setup_required (owner bug, D136 LAN before two-step) says set it up on the computer, never No access", async () => {
    const api = fakeApi(async () => { throw new ApiError(403, "2fa_setup_required"); });
    (api as unknown as { listener: string }).listener = "lan";
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    expect(await screen.findByTestId("setup-two-step-first")).toBeTruthy();
    expect(screen.queryByTestId("no-access")).toBeNull();
    expect(screen.getByRole("heading").textContent).toBe(SETUP_TWO_STEP_TEXT.heading);
    expect(screen.getByTestId("setup-two-step-how").textContent).toContain("sudo orcie signin");
    expect(screen.getByTestId("setup-two-step-enroll").textContent).toBe("On that computer, run orcie 2fa enroll (sudo orcie 2fa enroll on a server install) to set it up in the terminal.");
    expect(screen.getByTestId("setup-two-step-lan").textContent).toContain("isn't encrypted");
    fireEvent.click(screen.getByTestId("setup-two-step-signout"));
    await waitFor(() => expect(api.logout).toHaveBeenCalled());
  });
  it("2fa_setup_required on another address leaves out the home-network line", async () => {
    const api = fakeApi(async () => { throw new ApiError(403, "2fa_setup_required"); });
    (api as unknown as { listener: string }).listener = "public";
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    expect(await screen.findByTestId("setup-two-step-first")).toBeTruthy();
    expect(screen.queryByTestId("setup-two-step-lan")).toBeNull();
  });
  it("D140: in Chinese, with the commands kept as written", async () => {
    act(() => setLocale("zh-CN"));
    try {
      const api = fakeApi(async () => { throw new ApiError(403, "2fa_setup_required"); });
      (api as unknown as { listener: string }).listener = "lan";
      render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
      expect(await screen.findByTestId("setup-two-step-first")).toBeTruthy();
      expect(screen.getByRole("heading").textContent).toBe("请先设置双重验证");
      expect(screen.getByTestId("setup-two-step-enroll").textContent).toBe("在那台电脑上运行 orcie 2fa enroll（服务器安装请用 sudo orcie 2fa enroll），在终端里完成设置。");
      expect(screen.getByTestId("setup-two-step-how").textContent).toContain("sudo orcie signin");
      expect(screen.getByTestId("setup-two-step-lan").textContent).toContain("没有加密");
      expect(screen.getByTestId("setup-two-step-retry").textContent).toBe("重试");
    } finally { act(() => setLocale("en")); }
  });
  it("another failure offers Try again, which loads the app", async () => {
    let n = 0;
    const api = fakeApi(async () => { if (n++ === 0) throw new ApiError(500, "boom"); return [{ id: "dm-a", kind: "owner-dm", title: "a", unread: 0, lastSeq: 0, lastMessageAt: null }]; });
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    fireEvent.click(await screen.findByTestId("load-retry"));
    await waitFor(() => expect(screen.queryByTestId("load-failed")).toBeNull());
    expect(screen.queryByText("Loading…")).toBeNull();
    expect(api.conversations).toHaveBeenCalledTimes(2);
  });
});
