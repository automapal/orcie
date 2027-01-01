// #955 acceptance audit (board #232 Q35) [automapal-orcie-fe-3]: one test per criterion of #955 (a Dismiss on the browser help
// notice, owner #1233), run against main. Criteria 3 and 4 (the request ends like Hand back; the agent is told the owner
// declined, never that it was done) are checked on the server in packages/server/test/browser/d955-audit.test.ts; here the page
// side of 3. The 390 px layout (7) is a jsdom box: the rule in styles.css and the e2e that runs at 390 px.
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/App";
import { Api } from "../../src/api";
import { BrowserHelpNotice, type HelpAsk } from "../../src/browser/HelpNotice";
import { setLocale } from "../../src/i18n";
import en from "../../src/i18n/en.json";
import zh from "../../src/i18n/zh-CN.json";

const ROOT = join(__dirname, "../../../..");
afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

const ASKS: readonly HelpAsk[] = [{ id: "a_1", name: "Ada", reason: "sign in" }, { id: "a_2", name: "Bo" }, { id: "a_3", name: "Cy", reason: "a code" }];

function Harness({ fail = new Set<string>(), composer = true }: { fail?: ReadonlySet<string>; composer?: boolean }) {
  const [asks, setAsks] = useState<readonly HelpAsk[]>(ASKS);
  return (
    <main>
      <h1>Room</h1>
      <BrowserHelpNotice asks={asks} onOpen={() => undefined} onDismiss={async (id) => {
        if (fail.has(id)) throw new Error("browser_down");
        setAsks((l) => l.filter((a) => a.id !== id));
      }} />
      {composer ? <textarea id="message-box" data-testid="composer" /> : null}
    </main>
  );
}

class FakeES {
  onmessage: ((e: { data: string }) => void) | null = null; onerror = null; onopen = null;
  constructor(public url: string) { /* */ }
  close() { /* */ }
}

describe("#955 acceptance audit", () => {
  it("1. each notice has its own Dismiss, a real button named with the agent", () => {
    render(<BrowserHelpNotice asks={ASKS} onOpen={() => undefined} onDismiss={async () => undefined} />);
    for (const a of ASKS) {
      const b = screen.getByTestId(`browser-help-dismiss-${a.id}`);
      expect(b.tagName).toBe("BUTTON");
      expect(b).toHaveAttribute("type", "button");
      expect(screen.getByTestId(`browser-help-ask-${a.id}`)).toContainElement(b);
      expect(b).toHaveAccessibleName(`Dismiss ${a.name}'s request for help`);
    }
  });

  it("2. Dismiss all shows with two or more requests, not with one, and names the count", () => {
    const { rerender } = render(<BrowserHelpNotice asks={ASKS.slice(0, 2)} onOpen={() => undefined} onDismiss={async () => undefined} />);
    expect(screen.getByTestId("browser-help-dismiss-all")).toHaveAccessibleName("Dismiss all 2 requests for help");
    expect(screen.getByTestId("browser-help-dismiss-all")).toHaveTextContent(/^Dismiss all$/);
    rerender(<BrowserHelpNotice asks={ASKS.slice(0, 1)} onOpen={() => undefined} onDismiss={async () => undefined} />);
    expect(screen.queryByTestId("browser-help-dismiss-all")).toBeNull();
    expect(screen.getByTestId("browser-help-dismiss-a_1")).toBeTruthy();
  });

  it("3. (page) Dismiss posts the decline route and the notice and Needs you tag go with the state it answers", async () => {
    window.history.pushState({}, "", "/c/r-team");
    const T0 = "2026-12-05T10:00:00.000Z";
    const pending = { agentId: "a_echo", running: true, active: true, holder: "agent", since: T0, helpPending: true, helpReason: "sign in", session: 1 };
    const api = {
      session: vi.fn(async () => ({ personId: "owner", displayName: "Owner", role: "owner", secondFactorPassed: true, csrfToken: "t", features: { requests: false, files: false, browser: true } })),
      conversations: vi.fn(async () => [
        { id: "dm-echo", kind: "owner-dm", title: "echo", unread: 0, lastSeq: 0, lastMessageAt: null },
        { id: "r-team", kind: "room", title: "team", unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: [] },
      ]),
      messages: vi.fn(async () => []),
      agents: vi.fn(async () => [{ id: "a_echo", name: "echo", kind: "container", providerId: "fake", model: "m", status: "idle", dmId: "dm-echo", browser: true, browserStatus: "running" }]),
      browserDownloads: vi.fn(async () => ({ files: [], maxMb: 100 })), browserView: vi.fn(async () => pending),
      browserDecline: vi.fn(async () => ({ ...pending, active: false, helpPending: false, helpReason: undefined })),
      browserRelease: vi.fn(async () => ({ ...pending, helpPending: false })),
      people: vi.fn(async () => []),
      pauseState: vi.fn(async () => ({ paused: false })),
      providers: vi.fn(async () => []),
      authMethods: vi.fn(async () => ({ google: false })),
      csrfToken: () => "t",
      version: vi.fn(async () => undefined),
    } as unknown as Api & { browserDecline: ReturnType<typeof vi.fn>; browserRelease: ReturnType<typeof vi.fn> };
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} twoFactor={{ enrolled: true }} />);
    expect(await screen.findByTestId("help-tag")).toBeTruthy();
    fireEvent.click(await screen.findByTestId("browser-help-dismiss-a_echo"));
    await waitFor(() => expect(screen.queryByTestId("browser-help-notice")).toBeNull());
    expect(api.browserDecline).toHaveBeenCalledTimes(1);
    expect(api.browserDecline).toHaveBeenCalledWith("a_echo");
    expect(api.browserRelease).not.toHaveBeenCalled(); // its own route, so the agent hears "declined", not "handed back"
    expect(screen.queryByTestId("help-tag")).toBeNull();
    // The route itself: POST .../browser/decline with {}.
    const sess = { personId: "owner", displayName: "Owner", role: "owner", secondFactorPassed: true, csrfToken: "t", features: { requests: false, files: false, browser: true } };
    const f = vi.fn(async (url: string) => new Response(JSON.stringify(/\/api\/session$/.test(url) ? sess : { ...pending, helpPending: false }), { status: 200, headers: { "content-type": "application/json" } }));
    const real = new Api({ fetch: f as unknown as typeof fetch });
    await real.session();
    await real.browserDecline("a_echo");
    const [url, init] = f.mock.calls.at(-1) as unknown as [string, RequestInit];
    expect(url).toMatch(/\/api\/agents\/a_echo\/browser\/decline$/);
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({});
  });

  it("4. (server) the agent is told the owner declined, never that it was done: see packages/server/test/browser/d955-audit.test.ts", () => {
    expect(existsSync(join(ROOT, "packages/server/test/browser/d955-audit.test.ts"))).toBe(true);
  });

  it("5. tests exist: the component, the app, the e2e, and the server's route and tracker", () => {
    const at = (p: string) => readFileSync(join(ROOT, p), "utf8");
    expect(at("apps/web/test/chat/help-dismiss.test.tsx")).toMatch(/#955/);
    expect(at("packages/e2e/tests/help-dismiss.spec.ts")).toMatch(/browser-help-dismiss-all/);
    expect(at("packages/server/test/browser/browser-help-flow.test.ts")).toMatch(/\/browser\/decline/);
    expect(at("packages/server/test/browser/d130-help-resume.test.ts")).toMatch(/takeDeclined/);
  });

  it("6. en and 简体中文: every notice string is in both, translated, and each accessible name starts with its visible words", () => {
    const E = en as unknown as Record<string, string>, Z = zh as unknown as Record<string, string>;
    const keys = ["browser.noticeDismiss", "browser.noticeDismissLabel", "browser.noticeDismissAll", "browser.noticeDismissAllLabel", "browser.noticeDismissFailed", "browser.noticeAsk", "browser.noticeOpen", "browser.noticeOpenLabel"];
    for (const k of keys) {
      expect(E[k], k).toBeTruthy();
      expect(Z[k], k).toBeTruthy();
      expect(Z[k], k).not.toBe(E[k]);
      expect(Z[k], k).toMatch(/[一-鿿]/);
    }
    for (const locale of ["en", "zh-CN"] as const) {
      act(() => setLocale(locale));
      const { unmount } = render(<Harness fail={new Set(["a_2"])} />);
      for (const id of ["a_1", "browser-help-dismiss-all"]) {
        const b = id.startsWith("browser") ? screen.getByTestId(id) : screen.getByTestId(`browser-help-dismiss-${id}`);
        const name = b.getAttribute("aria-label") ?? "";
        expect(name.startsWith(b.textContent ?? "\u0000"), `${locale} ${id}`).toBe(true);
      }
      expect(screen.getByTestId("browser-help-dismiss-a_1")).toHaveTextContent(locale === "en" ? "Dismiss" : "忽略");
      unmount();
    }
  });

  it("6b. the refused-dismiss message is in the chosen language and describes its button", async () => {
    act(() => setLocale("zh-CN"));
    render(<Harness fail={new Set(["a_2"])} />);
    fireEvent.click(screen.getByTestId("browser-help-dismiss-a_2"));
    expect(await screen.findByTestId("browser-help-dismiss-error-a_2")).toHaveTextContent("没能忽略，请重试。");
    expect(screen.getByTestId("browser-help-dismiss-a_2")).toHaveAccessibleDescription("没能忽略，请重试。");
  });

  it("7. 390 px: at 640 px and below the actions take their own row with 44 px targets; the e2e runs at 390 px in both languages", () => {
    const css = readFileSync(join(__dirname, "../../src/styles.css"), "utf8").replace(/\s+/g, " ");
    expect(css).toMatch(/\.notice\.help-ask \{[^}]*flex-wrap: wrap/);
    expect(css).toMatch(/\.help-ask-text \{[^}]*min-width: 0/);
    expect(css).toMatch(/\.help-ask-reason \{[^}]*overflow-wrap: anywhere/);
    const m = /@media \(max-width: (\d+)px\) \{ \.help-ask-actions \{ flex: 1 1 100%; \}(.*?)\} \}/.exec(css);
    expect(m, "the narrow-screen rule").not.toBeNull();
    expect(Number(m![1])).toBeGreaterThanOrEqual(390);
    expect(m![2]).toMatch(/\.help-ask-actions \.gs-action, \.help-asks-all \.gs-action \{ min-height: 44px;/);
    const e2e = readFileSync(join(ROOT, "packages/e2e/tests/help-dismiss.spec.ts"), "utf8");
    expect(e2e).toMatch(/setViewportSize\(\{ width: 390/);
    expect(e2e).toMatch(/"zh-CN", "忽略", "全部忽略"/);
  });

  it("8. focus after a dismiss: the next Dismiss, the one before, then the composer (or the heading), never <body>", async () => {
    const { unmount } = render(<Harness />);
    const press = (id: string) => { const b = screen.getByTestId(`browser-help-dismiss-${id}`); b.focus(); fireEvent.click(b); };
    press("a_1");
    await waitFor(() => expect(screen.getByTestId("browser-help-dismiss-a_2")).toHaveFocus());
    press("a_3");
    await waitFor(() => expect(screen.getByTestId("browser-help-dismiss-a_2")).toHaveFocus());
    press("a_2");
    await waitFor(() => expect(screen.getByTestId("composer")).toHaveFocus());
    unmount();
    // No composer on this page: the page's heading, made focusable, never <body>.
    render(<Harness composer={false} />);
    const all = screen.getByTestId("browser-help-dismiss-all");
    all.focus();
    fireEvent.click(all);
    await waitFor(() => expect(screen.getByRole("heading", { name: "Room" })).toHaveFocus());
    expect(document.activeElement).not.toBe(document.body);
  });

  it("8b. a refused dismiss keeps focus on its own Dismiss; focus the owner moved elsewhere is left alone", async () => {
    const { unmount } = render(<Harness fail={new Set(["a_2"])} />);
    const b = screen.getByTestId("browser-help-dismiss-a_2");
    b.focus();
    fireEvent.click(b);
    await screen.findByTestId("browser-help-dismiss-error-a_2");
    await waitFor(() => expect(b).toHaveFocus());
    unmount();
    render(<Harness />);
    const d = screen.getByTestId("browser-help-dismiss-a_1");
    d.focus();
    fireEvent.click(d);
    screen.getByTestId("composer").focus(); // the owner went on typing before the answer came
    await waitFor(() => expect(screen.queryByTestId("browser-help-ask-a_1")).toBeNull());
    expect(screen.getByTestId("composer")).toHaveFocus();
  });
});
