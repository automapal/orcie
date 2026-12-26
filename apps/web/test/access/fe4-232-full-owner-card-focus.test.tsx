// @vitest-environment jsdom
// Board 232 [automapal-orcie-fe-4] (lead #497): when a "full owner only" card replaces a page for a scoped owner (Needs you,
// People, Tasks, Reminders), focus moves to the card's h1 (tabindex -1), as #1337 does for the read-only note, instead of staying
// on the body. The next Tab is Go to Home. en + zh-CN; a full owner's real page is unchanged.
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/App";
import { Api } from "../../src/api";
import { setLocale } from "../../src/i18n";

class FakeES { onmessage = null; onerror = null; onopen = null; constructor(public url: string) { /* */ } close() { /* */ } }
afterEach(() => { vi.unstubAllGlobals(); setLocale("en"); window.history.pushState({}, "", "/"); });

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const FULL_ONLY = /^\/api\/(people|tasks|reminders|providers|pause|drain|doctor|access-requests)(\/|$)/;

function server(scoped: boolean) {
  const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "http://localhost").pathname;
    if (path === "/api/session") return json(200, { personId: "p2", displayName: "Sam", role: "owner", secondFactorPassed: true, csrfToken: "t", features: scoped ? { requests: true } : { requests: true, drain: true, exports: true }, ...(scoped ? { scopedOwner: true } : {}) });
    if (scoped && FULL_ONLY.test(path)) return json(403, { error: "full_owner_only" });
    if (path === "/api/agents") return json(200, { agents: [{ id: "w1", name: "Writer", dmId: "dm-w1", status: "idle" }] });
    if (path === "/api/conversations") return json(200, { conversations: [{ id: "dm-w1", kind: "owner-dm", title: "Writer", unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: ["w1"] }] });
    return json(200, Object.fromEntries(["people", "providers", "tasks", "reminders", "requests", "messages", "items"].map((k) => [k, []])));
  });
  return new Api({ fetch: fetchImpl as unknown as typeof fetch });
}

const CARDS = [
  { path: "/needs", testid: "needs-full-owner-only", home: "needs-full-owner-home", en: "Only a full owner can open Needs you.", zh: "只有完整所有者可以打开“待你处理”。" },
  { path: "/people", testid: "full-owner-only-page", home: "full-owner-only-home", en: "Only a full owner can manage people.", zh: "只有完整所有者可以管理人员。" },
  { path: "/tasks", testid: "full-owner-page-only", home: "full-owner-page-home", en: "Only a full owner can open this page.", zh: "只有完整所有者可以打开这个页面。" },
  { path: "/reminders", testid: "full-owner-page-only", home: "full-owner-page-home", en: "Only a full owner can open this page.", zh: "只有完整所有者可以打开这个页面。" },
] as const;

describe("board 232: a full owner only card takes focus on its h1", () => {
  it.each(CARDS.flatMap((c) => (["en", "zh-CN"] as const).map((lang) => [c.path, lang, c] as const)))("%s (%s): focus is on the card's h1", async (path, lang, c) => {
    setLocale(lang);
    window.history.pushState({}, "", path);
    render(<App api={server(true)} EventSourceImpl={FakeES as never} pollMs={0} />);
    const h1 = await screen.findByTestId(c.testid);
    expect(h1.tagName).toBe("H1");
    expect(h1).toHaveTextContent(lang === "en" ? c.en : c.zh);
    expect(h1.getAttribute("tabindex")).toBe("-1");
    await waitFor(() => expect(document.activeElement).toBe(h1));
    await new Promise((r) => setTimeout(r, 80)); // the later loads settle; nothing takes focus back
    expect(document.activeElement).toBe(h1);
    expect(screen.getByTestId(c.home)).toHaveTextContent(lang === "en" ? "Go to Home" : "回到首页");
  });

  it("a full owner at /people gets People, whose title takes focus, not a card", async () => {
    window.history.pushState({}, "", "/people");
    render(<App api={server(false)} EventSourceImpl={FakeES as never} pollMs={0} />);
    const title = await screen.findByTestId("people-title");
    expect(screen.queryByTestId("full-owner-only-page")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(title));
  });
});
