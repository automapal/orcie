// @vitest-environment jsdom
// #484 [automapal-orcie-fe-4]: a scoped owner who opens /people got a blank pane (PeoplePage is for full owners only).
// They now read that only a full owner manages people, with a way Home. A full owner still gets People. en + zh-CN.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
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
    people: vi.fn(async () => { if (scoped) throw new ApiError(403, "full_owner_only"); return []; }),
    vaultList: vi.fn(async () => []),
    pauseState: vi.fn(async () => ({ paused: false })), providers: vi.fn(async () => []), authMethods: vi.fn(async () => ({ google: false })),
    csrfToken: () => "t", version: vi.fn(async () => undefined), logout: vi.fn(async () => undefined),
    activity: vi.fn(async () => ({ entries: [] })),
  } as unknown as Api;
}

describe("#484: People for a scoped owner", () => {
  it.each([["en", 1280], ["zh-CN", 1280], ["en", 390], ["zh-CN", 390]] as const)("says only a full owner manages people, not a blank pane (%s, %ipx)", async (lang, width) => {
    setLocale(lang);
    if (width === 390) vi.stubGlobal("matchMedia", (q: string) => ({ matches: q === "(max-width: 900px)", media: q, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    window.history.pushState({}, "", "/people");
    render(<App api={appApi(true)} EventSourceImpl={FakeES as never} pollMs={0} />);
    const card = await screen.findByTestId("full-owner-only-page");
    expect(card).toHaveTextContent(lang === "en" ? "Only a full owner can manage people." : "只有完整所有者可以管理人员。");
    expect(screen.queryByTestId("owner-only-page")).toBeNull(); // they are an owner; the member card would be wrong
    fireEvent.click(screen.getByTestId("full-owner-only-home"));
    await waitFor(() => expect(window.location.pathname).toBe("/"));
    expect(screen.queryByTestId("full-owner-only-page")).toBeNull();
  });

  it("a full owner still gets People, not the card", async () => {
    window.history.pushState({}, "", "/people");
    const api = appApi(false);
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    await waitFor(() => expect((api.people as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(1)); // the page lists people too
    expect(screen.queryByTestId("full-owner-only-page")).toBeNull();
  });
});
