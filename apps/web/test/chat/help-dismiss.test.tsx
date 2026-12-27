// #955 [automapal-orcie-fe-4]: each browser help notice has Dismiss (and Dismiss all with two or more). Dismiss calls
// POST .../browser/decline, the request leaves the page, and keyboard focus moves to the next request or to the composer.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/App";
import { Api } from "../../src/api";
import { BrowserHelpNotice, type HelpAsk } from "../../src/browser/HelpNotice";
import { setLocale } from "../../src/i18n";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

const ASKS: readonly HelpAsk[] = [{ id: "a_1", name: "Ada", reason: "sign in" }, { id: "a_2", name: "Bo" }, { id: "a_3", name: "Cy", reason: "a code" }];

/** The notice over a list the test owns: a resolved dismiss drops the ask, as the App's state does. */
function Harness({ fail = new Set<string>(), spy }: { fail?: ReadonlySet<string>; spy: (id: string) => void }) {
  const [asks, setAsks] = useState<readonly HelpAsk[]>(ASKS);
  return (
    <main>
      <h1>Room</h1>
      <BrowserHelpNotice asks={asks} onOpen={() => undefined} onDismiss={async (id) => {
        spy(id);
        if (fail.has(id)) throw new Error("browser_down");
        setAsks((l) => l.filter((a) => a.id !== id));
      }} />
      <textarea id="message-box" data-testid="composer" />
    </main>
  );
}

describe("#955 Dismiss on browser help notices", () => {
  it("each ask has Dismiss labelled with the agent's name; Dismiss all shows only with two or more", () => {
    const { rerender } = render(<BrowserHelpNotice asks={ASKS} onOpen={() => undefined} onDismiss={async () => undefined} />);
    expect(screen.getByTestId("browser-help-dismiss-a_1")).toHaveTextContent("Dismiss");
    expect(screen.getByTestId("browser-help-dismiss-a_1")).toHaveAttribute("aria-label", "Dismiss Ada's request for help");
    expect(screen.getByTestId("browser-help-dismiss-all")).toHaveAttribute("aria-label", "Dismiss all 3 requests for help");
    rerender(<BrowserHelpNotice asks={ASKS.slice(0, 1)} onOpen={() => undefined} onDismiss={async () => undefined} />);
    expect(screen.getByTestId("browser-help-dismiss-a_1")).toBeTruthy();
    expect(screen.queryByTestId("browser-help-dismiss-all")).toBeNull();
    // Without a handler (not the owner's page) there is no Dismiss at all.
    rerender(<BrowserHelpNotice asks={ASKS} onOpen={() => undefined} />);
    expect(screen.queryByTestId("browser-help-dismiss-a_1")).toBeNull();
    expect(screen.queryByTestId("browser-help-dismiss-all")).toBeNull();
  });

  it("focus goes to the next ask's Dismiss, to the one before when the last goes, then to the composer", async () => {
    const spy = vi.fn();
    render(<Harness spy={spy} />);
    const press = (id: string) => { const b = screen.getByTestId(`browser-help-dismiss-${id}`); b.focus(); fireEvent.click(b); };
    press("a_2");
    await waitFor(() => expect(screen.getByTestId("browser-help-dismiss-a_3")).toHaveFocus());
    expect(screen.queryByTestId("browser-help-ask-a_2")).toBeNull();
    press("a_3");
    await waitFor(() => expect(screen.getByTestId("browser-help-dismiss-a_1")).toHaveFocus());
    expect(screen.queryByTestId("browser-help-dismiss-all")).toBeNull(); // one left
    press("a_1");
    await waitFor(() => expect(screen.getByTestId("composer")).toHaveFocus());
    expect(screen.queryByTestId("browser-help-notice")).toBeNull();
    expect(spy.mock.calls.map((c) => c[0])).toEqual(["a_2", "a_3", "a_1"]);
  });

  it("Dismiss all ends every ask and puts focus on the composer", async () => {
    const spy = vi.fn();
    render(<Harness spy={spy} />);
    const all = screen.getByTestId("browser-help-dismiss-all");
    all.focus();
    fireEvent.click(all);
    await waitFor(() => expect(screen.queryByTestId("browser-help-notice")).toBeNull());
    // The list empties a render before the settled dismissals move focus.
    await waitFor(() => expect(screen.getByTestId("composer")).toHaveFocus());
    expect(spy.mock.calls.map((c) => c[0]).sort()).toEqual(["a_1", "a_2", "a_3"]);
  });

  it("a refused dismiss keeps the ask, says so, and leaves focus on its Dismiss to try again", async () => {
    const spy = vi.fn();
    render(<Harness spy={spy} fail={new Set(["a_2"])} />);
    const b = screen.getByTestId("browser-help-dismiss-a_2");
    b.focus();
    fireEvent.click(b);
    expect(await screen.findByTestId("browser-help-dismiss-error-a_2")).toHaveTextContent("Couldn't dismiss it. Try again.");
    expect(screen.getByTestId("browser-help-ask-a_2")).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId("browser-help-dismiss-a_2")).toHaveFocus());
  });

  it("Dismiss all with one refused: the others go, the refused one stays and takes focus", async () => {
    render(<Harness spy={() => undefined} fail={new Set(["a_3"])} />);
    fireEvent.click(screen.getByTestId("browser-help-dismiss-all"));
    await screen.findByTestId("browser-help-dismiss-error-a_3");
    expect(screen.queryByTestId("browser-help-ask-a_1")).toBeNull();
    expect(screen.queryByTestId("browser-help-ask-a_2")).toBeNull();
    await waitFor(() => expect(screen.getByTestId("browser-help-dismiss-a_3")).toHaveFocus());
  });

  it("in 简体中文", () => {
    act(() => setLocale("zh-CN"));
    render(<BrowserHelpNotice asks={ASKS.slice(0, 2)} onOpen={() => undefined} onDismiss={async () => undefined} />);
    expect(screen.getByTestId("browser-help-dismiss-a_1")).toHaveTextContent("忽略");
    expect(screen.getByTestId("browser-help-dismiss-a_1")).toHaveAttribute("aria-label", "忽略 Ada 的求助");
    expect(screen.getByTestId("browser-help-dismiss-all")).toHaveTextContent("全部忽略");
    // #392 [automapal-orcie-fe-3]: the name starts with the visible words (label in name).
    expect(screen.getByTestId("browser-help-dismiss-all")).toHaveAttribute("aria-label", "全部忽略（共 2 个求助）");
  });
});

class FakeES {
  static last: FakeES | undefined;
  onmessage: ((e: { data: string }) => void) | null = null; onerror = null; onopen = null;
  constructor(public url: string) { FakeES.last = this; }
  close() { /* */ }
}
afterEach(() => { FakeES.last = undefined; });
const T0 = "2026-12-05T10:00:00.000Z";

describe("#955 in the app", () => {
  it("Dismiss calls the decline route and the notice goes with the state it answers", async () => {
    window.history.pushState({}, "", "/c/r-team");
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
      people: vi.fn(async () => []),
      pauseState: vi.fn(async () => ({ paused: false })),
      providers: vi.fn(async () => []),
      authMethods: vi.fn(async () => ({ google: false })),
      csrfToken: () => "t",
      version: vi.fn(async () => undefined),
    } as unknown as Api & { browserDecline: ReturnType<typeof vi.fn> };
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} twoFactor={{ enrolled: true }} />);
    const b = await screen.findByTestId("browser-help-dismiss-a_echo");
    b.focus();
    fireEvent.click(b);
    await waitFor(() => expect(screen.queryByTestId("browser-help-notice")).toBeNull());
    expect(api.browserDecline).toHaveBeenCalledWith("a_echo");
    expect(screen.queryByTestId("help-tag")).toBeNull();
    await waitFor(() => expect(document.activeElement?.id).toBe("message-box"));
  });
});
