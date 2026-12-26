// @vitest-environment jsdom
// #484 [automapal-orcie-fe-4]: Home's tips told a scoped owner about "Needs you in the sidebar" and "Pause all at the bottom
// of the sidebar", but a scoped owner has neither. Now those two tips show only to someone who has them. en + zh-CN.
import { render, screen, waitFor } from "@testing-library/react";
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
  } as unknown as Api;
}

describe("#484: Home tips for a scoped owner", () => {
  it.each([["en", 1280], ["zh-CN", 1280], ["en", 390], ["zh-CN", 390]] as const)("leaves out the Needs you and Pause all tips (%s, %ipx)", async (lang, width) => {
    setLocale(lang);
    if (width === 390) vi.stubGlobal("matchMedia", (q: string) => ({ matches: q === "(max-width: 900px)", media: q, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    const api = appApi(true);
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    const tips = await screen.findByRole("list", { name: lang === "en" ? "Tips" : "提示" });
    await waitFor(() => expect(api.people).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 60));
    expect(tips.querySelectorAll("li").length).toBeGreaterThan(0);
    expect(tips).not.toHaveTextContent(lang === "en" ? "Needs you" : "待你处理");
    expect(tips).not.toHaveTextContent(lang === "en" ? "Pause all" : "全部暂停");
  });

  it("a full owner still reads both tips", async () => {
    const api = appApi(false);
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    const tips = await screen.findByRole("list", { name: "Tips" });
    await waitFor(() => expect(tips).toHaveTextContent("Needs you"));
    expect(tips).toHaveTextContent("Pause all");
  });
});
