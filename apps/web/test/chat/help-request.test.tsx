// B4 on the page (GAPS "Browser help request"): an agent asks the owner to take over its browser. The owner sees it in any
// conversation, with the reason as plain text, the agent's chat gets a "Needs you" tag, and one button opens that browser.
import { render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/App";
import { Api } from "../../src/api";

class FakeES {
  static last: FakeES | undefined;
  onmessage: ((e: { data: string }) => void) | null = null; onerror = null; onopen = null;
  constructor(public url: string) { FakeES.last = this; }
  close() { /* */ }
  emit(o: unknown) { this.onmessage?.({ data: JSON.stringify(o) }); }
}
// Each test waits for its own App's stream: cleared between tests, so an event can't reach the previous test's stream (the race
// fixed in app.test on 6d066491).
afterEach(() => { FakeES.last = undefined; });
const ownStream = async (): Promise<FakeES> => { await waitFor(() => expect(FakeES.last).toBeDefined()); return FakeES.last!; };
const base = { personId: "owner", displayName: "Owner", role: "owner", secondFactorPassed: true, csrfToken: "t" };
const T0 = "2026-12-05T10:00:00.000Z";
const idle = { agentId: "a_echo", running: true, active: false, holder: "agent", since: T0, helpPending: false, session: 1 };

function fakeApi(view: unknown, browser = true, browserStatus = "running") {
  return {
    session: vi.fn(async () => ({ ...base, features: { requests: false, files: false, browser } })),
    conversations: vi.fn(async () => [
      { id: "dm-echo", kind: "owner-dm", title: "echo", unread: 0, lastSeq: 0, lastMessageAt: null },
      { id: "r-team", kind: "room", title: "team", unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: [] },
    ]),
    messages: vi.fn(async () => []),
    agents: vi.fn(async () => [{ id: "a_echo", name: "echo", kind: "container", providerId: "fake", model: "m", status: "idle", dmId: "dm-echo", browser: true, browserStatus }]),
    browserDownloads: vi.fn(async () => ({ files: [], maxMb: 100 })), browserView: vi.fn(async () => view),
    people: vi.fn(async () => []),
    pauseState: vi.fn(async () => ({ paused: false })),
    providers: vi.fn(async () => []),
    authMethods: vi.fn(async () => ({ google: false })),
    csrfToken: () => "t",
    version: vi.fn(async () => undefined),
  } as unknown as Api & { browserView: ReturnType<typeof vi.fn>; agents: ReturnType<typeof vi.fn> };
}

describe("browser help request", () => {
  it("a request made before the page opened shows in a room, tags the agent's chat, and opens its browser", async () => {
    window.history.pushState({}, "", "/c/r-team");
    const api = fakeApi({ ...idle, active: true, helpPending: true, helpReason: "Please sign me in to login.example" });
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} twoFactor={{ enrolled: true }} />);
    const ask = await screen.findByTestId("browser-help-ask-a_echo");
    expect(ask).toHaveTextContent("echo needs your help in its browser.");
    expect(within(ask).getByTestId("browser-help-ask-reason")).toHaveTextContent("Please sign me in to login.example");
    expect(screen.getByTestId("help-tag")).toHaveTextContent("Needs you");
    expect(screen.queryByTestId("browser-panel")).toBeNull();
    screen.getByTestId("browser-help-open-a_echo").click();
    expect(await screen.findByTestId("browser-panel")).toBeTruthy();
    expect(window.location.pathname).toBe("/c/dm-echo");
    // The open view says it already; the notice doesn't repeat it.
    expect(screen.queryByTestId("browser-help-notice")).toBeNull();
    // Closing the view brings the notice back while the request is open, and its button reopens the view.
    screen.getByTestId("browser-close").click();
    await screen.findByTestId("browser-help-notice");
    screen.getByTestId("browser-help-open-a_echo").click();
    expect(await screen.findByTestId("browser-panel")).toBeTruthy();
  });

  it("follows the stream: a reason is plain text, and an answered request goes away", async () => {
    window.history.pushState({}, "", "/c/r-team");
    const api = fakeApi(idle);
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} twoFactor={{ enrolled: true }} />);
    await waitFor(() => expect(api.browserView).toHaveBeenCalledWith("a_echo"));
    expect(screen.queryByTestId("browser-help-notice")).toBeNull(); // nothing pending: browsing alone shows nothing here
    const es = await ownStream();
    const ev = (id: number, helpPending: boolean, helpReason?: string) => es.emit({ id, type: "browser", agentId: "a_echo", state: { active: true, holder: "agent", since: T0, helpPending, session: 1, ...(helpReason ? { helpReason } : {}) } });
    ev(1, true, "<b>Enter</b> the code from https://evil.example");
    const reason = await screen.findByTestId("browser-help-ask-reason");
    expect(reason.textContent).toBe("<b>Enter</b> the code from https://evil.example");
    expect(reason.querySelector("b, a")).toBeNull();
    ev(2, false);
    await waitFor(() => expect(screen.queryByTestId("browser-help-notice")).toBeNull());
    expect(screen.queryByTestId("help-tag")).toBeNull();
  });

  it("never asks a stopped browser for its state (an idle agent's would answer 503), and asks once it runs", async () => {
    window.history.pushState({}, "", "/c/r-team");
    const api = fakeApi({ ...idle, helpPending: true, helpReason: "x" }, true, "stopped");
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} twoFactor={{ enrolled: true }} />);
    await waitFor(() => expect(api.agents).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 30));
    expect(api.browserView).not.toHaveBeenCalled();
    (await ownStream()).emit({ id: 1, type: "agent", agentId: "a_echo", status: "working", workingIn: [], browserStatus: "running" });
    await waitFor(() => expect(api.browserView).toHaveBeenCalledWith("a_echo"));
    expect(await screen.findByTestId("browser-help-notice")).toBeTruthy();
  });

  it("a request whose reason is withheld (the agent had browsed) says why there is none, in words", async () => {
    window.history.pushState({}, "", "/c/r-team");
    const api = fakeApi({ ...idle, helpPending: true });
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} twoFactor={{ enrolled: true }} />);
    expect(await screen.findByTestId("browser-help-ask-hidden")).toHaveTextContent("It gave no reason: it had already read a web page");
    expect(screen.queryByTestId("browser-help-ask-reason")).toBeNull();
  });

  it("nothing while the server has no browser", async () => {
    window.history.pushState({}, "", "/c/r-team");
    const api = fakeApi({ ...idle, helpPending: true, helpReason: "x" }, false);
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} twoFactor={{ enrolled: true }} />);
    await waitFor(() => expect(api.agents).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 30));
    expect(api.browserView).not.toHaveBeenCalled();
    expect(screen.queryByTestId("browser-help-notice")).toBeNull();
  });
});
