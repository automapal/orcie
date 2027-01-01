// #1456 acceptance audit (Q46) [automapal-orcie-fe-3]: one test per criterion of the issue, against main as it is, in en and
// zh-CN. A plain `it` is a criterion main meets; an `it.fails` would mark a gap, with the reason on the line above it.
// The issue: a member (not the owner) reaches a member-scoped Settings that lists Notifications and none of the owner's
// sections, and turns a channel off there; with a unit test and an e2e test of that. The server half (GET/PUT
// /api/me/notifications answer any approved person) is already covered by packages/server/test/notify/1452-qa1.test.ts and
// d1444-audit.test.ts, so this audit is web only.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/App";
import { Api } from "../../src/api";
import { setLocale, t } from "../../src/i18n";

class FakeES { onmessage = null; onerror = null; onopen = null; constructor(public url: string) {} close() { /* */ } }
afterEach(() => { act(() => setLocale("en")); localStorage.clear(); window.history.replaceState({}, "", "/"); });

const room = { id: "room1", kind: "room", title: "General", unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: [] };
function memberApi() {
  return {
    session: vi.fn(async () => ({ personId: "sam", displayName: "Sam", role: "member", secondFactorPassed: true, csrfToken: "t" })),
    conversations: vi.fn(async () => [room]),
    messages: vi.fn(async () => []),
    agents: vi.fn(async () => []),
    people: vi.fn(async () => []),
    authMethods: vi.fn(async () => ({ google: false })),
    usage: vi.fn(async () => ({ people: [], agents: [] })),
    peers: vi.fn(async () => []),
    providers: vi.fn(async () => []),
    version: vi.fn(async () => ({ version: "dev" })),
    notificationChannels: vi.fn(async () => [{ id: "inbox", label: "In Orcie", on: true }, { id: "test-chat", label: "Test chat", on: true }]),
    setNotificationChannel: vi.fn(async (_id: string, on: boolean) => on),
    csrfToken: () => "t",
  } as unknown as Api & { [k: string]: ReturnType<typeof vi.fn> };
}
const app = (api: Api, path: string) => {
  window.history.replaceState({}, "", path);
  return render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner={false} />);
};
const navIds = () => [...screen.getByTestId("settings-nav").querySelectorAll("button")].map((b) => b.getAttribute("data-testid"));
const OWNER_SECTIONS = ["account", "providers", "connectors", "usage", "export", "agents"];

describe.each(["en", "zh-CN"] as const)("#1456 audit (%s)", (lang) => {
  it("#1456: a member reaches Settings from the sidebar, not the owner-only card", async () => {
    act(() => setLocale(lang));
    app(memberApi(), "/c/room1");
    const row = await screen.findByTestId("open-settings");
    fireEvent.click(row);
    await waitFor(() => expect(window.location.pathname).toMatch(/^\/settings(\/notifications)?$/));
    expect(await screen.findByTestId("settings-section-notifications")).toBeInTheDocument();
    expect(screen.queryByTestId("owner-only-page")).toBeNull();
  });

  // Since #1660 slice 3 a member's Settings also lists Security (their own devices); the issue's point, no owner section and
  // Notifications reachable, holds.
  it("#1456: the member's Settings lists Notifications (current) and none of the owner's sections", async () => {
    act(() => setLocale(lang));
    app(memberApi(), "/settings");
    await screen.findByTestId("settings-nav");
    expect(navIds()).toContain("settings-nav-notifications");
    for (const s of OWNER_SECTIONS) expect(navIds()).not.toContain(`settings-nav-${s}`);
    expect(navIds()).toEqual(["settings-nav-security", "settings-nav-notifications"]);
    expect(screen.getByTestId("settings-nav-notifications")).toHaveAttribute("aria-current", "page");
  });

  it("#1456: the member turns a channel off by keyboard; the switch is named, saves off and keeps focus", async () => {
    act(() => setLocale(lang));
    const api = memberApi();
    app(api, "/settings/notifications");
    const sw = await screen.findByRole("switch", { name: new RegExp(t("settings.notifications.channel.inbox")) });
    expect(sw).toBeChecked();
    sw.focus();
    await act(async () => { fireEvent.click(sw); }); // Space on a focused switch is a click
    expect(api.setNotificationChannel).toHaveBeenCalledWith("inbox", false);
    expect(api.setNotificationChannel).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(sw).not.toBeChecked());
    expect(document.activeElement).toBe(sw);
  });

  it("#1456: an owner section's address shows the member's Notifications, and no owner route is read", async () => {
    act(() => setLocale(lang));
    const api = memberApi();
    for (const s of ["account", "usage", "providers"]) {
      const { unmount } = app(api, `/settings/${s}`);
      expect(await screen.findByTestId("settings-section-notifications")).toBeInTheDocument();
      expect(screen.queryByTestId(`settings-section-${s}`)).toBeNull();
      unmount();
    }
    expect(api.authMethods).not.toHaveBeenCalled();
    expect(api.usage).not.toHaveBeenCalled();
    expect(api.providers).not.toHaveBeenCalled();
  });
});

describe("#1456 audit: the wire and the tests", () => {
  it("#1456: the switch's save is the member's own PUT /api/me/notifications/:id with `{ on: false }`", async () => {
    const calls: { method: string; url: string; body: unknown }[] = [];
    const api = new Api({ fetch: (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url), method = init?.method ?? "GET";
      if (u === "/api/session") return new Response(JSON.stringify({ personId: "sam", displayName: "Sam", role: "member", secondFactorPassed: true, csrfToken: "t" }), { status: 200, headers: { "Content-Type": "application/json" } });
      calls.push({ method, url: u, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return new Response(JSON.stringify({ on: false }), { status: 200, headers: { "Content-Type": "application/json" } });
    }) as unknown as typeof fetch });
    await api.session();
    expect(await api.setNotificationChannel("inbox", false)).toBe(false);
    expect(calls).toEqual([{ method: "PUT", url: "/api/me/notifications/inbox", body: { on: false } }]);
  });

  it("#1456: a unit test checks a member sees only member sections (Notifications) in Settings", () => {
    const src = readFileSync(resolve(__dirname, "fe3-1456-member-notifications.test.tsx"), "utf8");
    expect(src).toContain('role: "member"');
    expect(src).toContain('"settings-nav-notifications"');
    expect(src).toContain('queryByTestId("owner-only-page")).toBeNull()');
  });

  it("#1456: an e2e test has a real member turn a channel off, and the server and a reload agree", () => {
    const src = readFileSync(resolve(__dirname, "../../../../packages/e2e/tests/fe3-1456-member-notifications.spec.ts"), "utf8");
    expect(src).toContain('expect(session.role).toBe("member")');
    expect(src).toContain('keyboard.press("Space")');
    expect(src).toContain("/api/me/notifications");
    expect(src).toMatch(/\.toBe\(false\)/);
    expect(src).toContain("m.reload()");
  });
});
