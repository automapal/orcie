// D84 step 3 (GAPS 163) [automapal-orcie-be]: once the cloud link finishes, the owner's own Orcie names the linked Google account
// in full, once, with a way to disconnect; dismissing it tells the server. A member never sees it, and Settings keeps the mask.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/App";
import { parseAccount } from "../../src/account";
import type { Api } from "../../src/api";
import { setLocale } from "../../src/i18n";

class FakeES {
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onopen: (() => void) | null = null;
  constructor(public url: string) { /* */ }
  close() { /* */ }
}
afterEach(() => { act(() => setLocale("en")); localStorage.clear(); window.history.pushState({}, "", "/"); });
const cloud = { name: null, email: null, linked: true, account: "ann.smith@example.com", linkNotice: true };
const fakeApi = (role: "owner" | "member" = "owner", c: Record<string, unknown> = cloud) => {
  const session = { personId: role, displayName: "Ann", role, secondFactorPassed: true, csrfToken: "t", me: { email: "ann.smith@example.com", role }, cloud: c };
  return {
    session: vi.fn(async () => session), conversations: vi.fn(async () => []), messages: vi.fn(async () => []),
    hirePlan: vi.fn(async () => undefined), providers: vi.fn(async () => []), agents: vi.fn(async () => []),
    authMethods: vi.fn(async () => ({ google: false })), csrfToken: () => "t", version: vi.fn(async () => ({ version: "0.0.53", build: "x" })),
    cloudLinkNoticeSeen: vi.fn(async () => undefined),
  } as unknown as Api & { cloudLinkNoticeSeen: ReturnType<typeof vi.fn> };
};
const app = (api: Api, isOwner = true) => render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner={isOwner} />);

describe("D84 step 3: the one-time notice of the linked account", () => {
  it("parses cloud.linkNotice only when it is true", () => {
    expect(parseAccount({ me: { email: "o@e.t", role: "owner" }, cloud: { ...cloud, linkNotice: true } }).cloud?.linkNotice).toBe(true);
    expect(parseAccount({ me: { email: "o@e.t", role: "owner" }, cloud: { ...cloud, linkNotice: "yes" } }).cloud?.linkNotice).toBeUndefined();
  });

  it("the owner sees the full address, unmasked; Dismiss tells the server and hides it", async () => {
    const api = fakeApi();
    app(api);
    const n = await screen.findByTestId("cloud-linked-notice");
    expect(n).toHaveTextContent("Linked to ann.smith@example.com. If this isn't your Google account, disconnect now.");
    expect(n).not.toHaveTextContent("•");
    fireEvent.click(screen.getByTestId("cloud-linked-notice-ok"));
    expect(screen.queryByTestId("cloud-linked-notice")).toBeNull();
    await waitFor(() => expect(api.cloudLinkNoticeSeen).toHaveBeenCalledTimes(1));
  });

  it("in 简体中文", async () => {
    act(() => setLocale("zh-CN"));
    app(fakeApi());
    expect(await screen.findByTestId("cloud-linked-notice")).toHaveTextContent("已链接到 ann.smith@example.com。如果这不是你的 Google 账号，请立即断开连接。");
  });

  it("no notice once seen, nor for a member", async () => {
    const { linkNotice: _, ...seen } = cloud;
    app(fakeApi("owner", seen));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.queryByTestId("cloud-linked-notice")).toBeNull();
    cleanup();
    app(fakeApi("member"), false);
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.queryByTestId("cloud-linked-notice")).toBeNull();
  });
});
