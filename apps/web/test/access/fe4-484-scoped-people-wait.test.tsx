// @vitest-environment jsdom
// #484 [automapal-orcie-fe-4] (QA-1 on #1371): while /api/people was slow, App rendered PeoplePage before it knew whether
// this owner was scoped, so a scoped owner saw People's red "not allowed" flash before the full-owner card. Now a busy
// "Loading" section waits for the owner check, then a scoped owner gets the card and a full owner gets People. en + zh-CN.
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
    // a slow /api/people: the answer lands well after first render
    people: vi.fn(async () => { await new Promise((r) => setTimeout(r, 40)); if (scoped) throw new ApiError(403, "full_owner_only"); return []; }),
    vaultList: vi.fn(async () => []),
    pauseState: vi.fn(async () => ({ paused: false })), providers: vi.fn(async () => []), authMethods: vi.fn(async () => ({ google: false })),
    csrfToken: () => "t", version: vi.fn(async () => undefined), logout: vi.fn(async () => undefined),
    activity: vi.fn(async () => ({ entries: [] })),
  } as unknown as Api;
}

/** Notes every time People's page or an alert is in the DOM, however briefly. */
function watch() {
  const seen = { page: false, alert: false, wait: false };
  const look = () => {
    const w = document.querySelector('[data-testid="people-owner-wait"]');
    if (w && w.getAttribute("aria-busy") === "true" && /Loading|正在加载/.test(w.textContent ?? "")) seen.wait = true;
    if (document.querySelector('[data-testid="people-page"]')) seen.page = true;
    if (document.querySelector('[role="alert"], .error')) seen.alert = true;
  };
  const mo = new MutationObserver(look);
  mo.observe(document.body, { childList: true, subtree: true, characterData: true });
  return { seen, stop: () => mo.disconnect() };
}

describe("#484: People waits for the owner check", () => {
  it.each([["en", 1280], ["zh-CN", 1280], ["en", 390], ["zh-CN", 390]] as const)("a scoped owner never sees People or its red error (%s, %ipx)", async (lang, width) => {
    setLocale(lang);
    if (width === 390) vi.stubGlobal("matchMedia", (q: string) => ({ matches: q === "(max-width: 900px)", media: q, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    window.history.pushState({}, "", "/people");
    const w = watch();
    render(<App api={appApi(true)} EventSourceImpl={FakeES as never} pollMs={0} />);
    await screen.findByTestId("full-owner-only-page");
    w.stop();
    expect(w.seen.page).toBe(false); // People never rendered for them, not even for a moment
    expect(w.seen.alert).toBe(false); // so no red "not allowed"
    expect(w.seen.wait).toBe(true); // a busy Loading section held the place instead
    expect(screen.queryByTestId("people-owner-wait")).toBeNull();
  });

  it("a full owner still gets People once the check lands", async () => {
    window.history.pushState({}, "", "/people");
    render(<App api={appApi(false)} EventSourceImpl={FakeES as never} pollMs={0} />);
    await screen.findByTestId("people-page");
    expect(screen.queryByTestId("people-owner-wait")).toBeNull();
    expect(screen.queryByTestId("full-owner-only-page")).toBeNull();
  });
});
