// @vitest-environment jsdom
// #484 [automapal-orcie-fe-4]: a scoped owner who opened /settings saw "You are not allowed to do that." above Usage: the page
// rendered before the App's owner check, loaded full-owner routes (People) and showed their 403. It now waits for the check.
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/App";
import { ApiError, type Api } from "../../src/api";
import { setLocale } from "../../src/i18n";

class FakeES { onmessage = null; onerror = null; onopen = null; constructor(public url: string) { /* */ } close() { /* */ } }
afterEach(() => { vi.unstubAllGlobals(); setLocale("en"); window.history.pushState({}, "", "/"); });

function appApi(scoped: boolean) {
  return {
    session: vi.fn(async () => ({ personId: "p1", displayName: "Sam", role: "owner", secondFactorPassed: true, csrfToken: "t" })),
    conversations: vi.fn(async () => [{ id: "dm-w1", kind: "owner-dm", title: "Writer", unread: 0, lastSeq: 0, lastMessageAt: null }]),
    messages: vi.fn(async () => []), agents: vi.fn(async () => [{ id: "w1", name: "Writer", dmId: "dm-w1", status: "idle" }]),
    people: vi.fn(async () => { await new Promise((r) => setTimeout(r, 30)); if (scoped) throw new ApiError(403, "full_owner_only"); return []; }), // a real round trip: the 403 lands after first render
    vaultList: vi.fn(async () => []), usage: vi.fn(async () => ({ range: "today", since: "2026-12-26", pricesDate: "2026-12-26", people: [], agents: [], pairs: [] })),
    pauseState: vi.fn(async () => ({ paused: false })), providers: vi.fn(async () => []), authMethods: vi.fn(async () => ({ google: false })),
    csrfToken: () => "t", version: vi.fn(async () => undefined), logout: vi.fn(async () => undefined),
    activity: vi.fn(async () => ({ entries: [] })),
  } as unknown as Api & { people: ReturnType<typeof vi.fn>; authMethods: ReturnType<typeof vi.fn> };
}

describe("#484: Settings for a scoped owner", () => {
  it.each([["en", 1280], ["zh-CN", 1280], ["en", 390], ["zh-CN", 390]] as const)("opens on Usage with no 'not allowed' banner (%s, %ipx)", async (lang, width) => {
    setLocale(lang);
    if (width === 390) vi.stubGlobal("matchMedia", (q: string) => ({ matches: q === "(max-width: 900px)", media: q, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    window.history.pushState({}, "", "/settings");
    const api = appApi(true);
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    const page = await screen.findByTestId("settings-page");
    await new Promise((r) => setTimeout(r, 120));
    expect(page).not.toHaveTextContent(lang === "en" ? "You are not allowed to do that." : "你没有权限这样做");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(api.people).toHaveBeenCalledTimes(1); // only the App's own role probe; the page asks for no full-owner list
    expect(api.authMethods).not.toHaveBeenCalled(); // the Account section did not load
  });

  it("a full owner still gets the Account section's load", async () => {
    window.history.pushState({}, "", "/settings");
    const api = appApi(false);
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    await screen.findByTestId("settings-page");
    await waitFor(() => expect(api.people.mock.calls.length).toBeGreaterThan(1));
  });
});
