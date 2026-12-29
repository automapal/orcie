// #1456 [automapal-orcie-fe-3]: a member reaches Settings from the sidebar and it lists Notifications only (GET/PUT
// /api/me/notifications are any approved person's), not the owner-only card; none of the owner's Settings routes are read.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/App";
import type { Api } from "../../src/api";
import { setLocale, t } from "../../src/i18n";

class FakeES { onmessage = null; onerror = null; onopen = null; constructor(public url: string) {} close() { /* */ } }
afterEach(() => { act(() => setLocale("en")); localStorage.clear(); window.history.replaceState({}, "", "/"); });

const room = { id: "room1", kind: "room", title: "General", unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: [] };
function memberApi() {
  return {
    session: vi.fn(async () => ({ personId: "pat", displayName: "Pat", role: "member", secondFactorPassed: true, csrfToken: "t" })),
    conversations: vi.fn(async () => [room]),
    messages: vi.fn(async () => []),
    agents: vi.fn(async () => []),
    people: vi.fn(async () => []),
    authMethods: vi.fn(async () => ({ google: false })),
    usage: vi.fn(async () => ({ people: [], agents: [] })),
    peers: vi.fn(async () => []),
    providers: vi.fn(async () => []),
    version: vi.fn(async () => ({ version: "dev" })),
    notificationChannels: vi.fn(async () => [{ id: "inbox", label: "In Orcie", on: true }]),
    setNotificationChannel: vi.fn(async (_id: string, on: boolean) => on),
    csrfToken: () => "t",
  } as unknown as Api;
}

describe.each(["en", "zh-CN"] as const)("#1456 a member's Settings (%s)", (lang) => {
  it("the sidebar opens Settings, which lists Notifications only, and a switch saves", async () => {
    act(() => setLocale(lang));
    const api = memberApi();
    window.history.replaceState({}, "", "/c/room1");
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner={false} />);
    const row = await screen.findByTestId("open-settings");
    expect(row).toHaveAccessibleDescription(t("side.settings.memberHint"));
    expect(screen.queryByTestId("open-people")).toBeNull();
    fireEvent.click(row);
    await waitFor(() => expect(window.location.pathname).toBe("/settings"));
    expect(screen.queryByTestId("owner-only-page")).toBeNull();
    const nav = await screen.findByTestId("settings-nav");
    expect([...nav.querySelectorAll("button")].map((b) => b.getAttribute("data-testid"))).toEqual(["settings-nav-security", "settings-nav-notifications"]); // #1660 slice 3 [automapal-orcie-fe-2]: and Security (own devices)
    expect(screen.getByTestId("settings-nav-notifications")).toHaveAttribute("aria-current", "page");
    const sw = await screen.findByRole("switch", { name: new RegExp(t("settings.notifications.channel.inbox")) });
    await act(async () => { fireEvent.click(sw); });
    expect(api.setNotificationChannel).toHaveBeenCalledWith("inbox", false);
    expect(sw).not.toBeChecked();
    // The owner's sections read owner routes; a member's Settings reads none of them.
    expect(api.authMethods).not.toHaveBeenCalled();
    expect(api.usage).not.toHaveBeenCalled();
  });

  it("an address of an owner's section (/settings/account) shows Notifications", async () => {
    act(() => setLocale(lang));
    window.history.replaceState({}, "", "/settings/account");
    render(<App api={memberApi()} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner={false} />);
    expect(await screen.findByTestId("settings-section-notifications")).toBeInTheDocument();
    expect(screen.queryByTestId("settings-section-account")).toBeNull();
    expect(screen.queryByTestId("settings-nav-account")).toBeNull();
  });
});
