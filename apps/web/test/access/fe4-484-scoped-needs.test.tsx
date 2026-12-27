// @vitest-environment jsdom
// #484 [automapal-orcie-fe-4]: a scoped owner has no Needs you in the sidebar, but /needs still opened the full owner's page,
// whose People requests answer 403 ("can't be listed here"). Now they read that Needs you is a full owner's page, with a way
// Home, and no request lists are fetched. A full owner still gets the page. en + zh-CN.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/App";
import { ApiError, type Api } from "../../src/api";
import { setLocale } from "../../src/i18n";

class FakeES { onmessage = null; onerror = null; onopen = null; constructor(public url: string) { /* */ } close() { /* */ } }
afterEach(() => { vi.unstubAllGlobals(); setLocale("en"); window.history.pushState({}, "", "/"); });

function appApi(scoped: boolean) {
  return {
    session: vi.fn(async () => ({ personId: "p1", displayName: "Sam", role: "owner", secondFactorPassed: true, csrfToken: "t", features: { requests: true } })),
    conversations: vi.fn(async () => [{ id: "dm-w1", kind: "owner-dm", title: "Writer", unread: 0, lastSeq: 0, lastMessageAt: null }]),
    messages: vi.fn(async () => []), agents: vi.fn(async () => [{ id: "w1", name: "Writer", dmId: "dm-w1", status: "idle" }]),
    // a real round trip: the 403 lands after first render
    people: vi.fn(async () => { await new Promise((r) => setTimeout(r, 30)); if (scoped) throw new ApiError(403, "full_owner_only"); return []; }),
    requests: vi.fn(async () => ({ requests: [], openCount: 0 })), promises: vi.fn(async () => []),
    accessRequests: vi.fn(async () => { if (scoped) throw new ApiError(403, "full_owner_only"); return { requests: [] }; }),
    vaultList: vi.fn(async () => []),
    pauseState: vi.fn(async () => ({ paused: false })), providers: vi.fn(async () => []), authMethods: vi.fn(async () => ({ google: false })),
    csrfToken: () => "t", version: vi.fn(async () => undefined), logout: vi.fn(async () => undefined),
    activity: vi.fn(async () => ({ entries: [] })),
  } as unknown as Api & { requests: ReturnType<typeof vi.fn>; accessRequests: ReturnType<typeof vi.fn> };
}

describe("#484: Needs you for a scoped owner", () => {
  it.each([["en", 1280], ["zh-CN", 1280], ["en", 390], ["zh-CN", 390]] as const)("says Needs you is a full owner's page and fetches no requests (%s, %ipx)", async (lang, width) => {
    setLocale(lang);
    if (width === 390) vi.stubGlobal("matchMedia", (q: string) => ({ matches: q === "(max-width: 900px)", media: q, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    window.history.pushState({}, "", "/needs");
    const api = appApi(true);
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    const card = await screen.findByTestId("needs-full-owner-only");
    expect(card).toHaveTextContent(lang === "en" ? "Only a full owner can open Needs you." : "只有完整所有者可以打开“待你处理”。");
    expect(screen.queryByTestId("needs-page")).toBeNull();
    expect(api.requests).not.toHaveBeenCalled();
    expect(api.accessRequests).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("needs-full-owner-home"));
    await waitFor(() => expect(window.location.pathname).toBe("/"));
  });

  it("a full owner still gets Needs you", async () => {
    window.history.pushState({}, "", "/needs");
    const api = appApi(false);
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    await screen.findByTestId("needs-page");
    expect(screen.queryByTestId("needs-full-owner-only")).toBeNull();
    await waitFor(() => expect(api.requests).toHaveBeenCalled());
  });
});
