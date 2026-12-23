// GET /api/session `features` (finding 1 on #23): the page calls an optional route group only when the server says it serves it,
// so a route that would answer 501 is never called and never logs a console error.
import { render, screen, waitFor } from "@testing-library/react";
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
// A stream left from the test before must never take this test's events (release CI on 8606517: under load the DM header
// rendered before this App opened its stream, so the event went to the old one and the panel never opened).
afterEach(() => { FakeES.last = undefined; });
const liveStream = async (): Promise<FakeES> => { await waitFor(() => expect(FakeES.last).toBeDefined(), { timeout: 12_000 }); return FakeES.last!; };
const base = { personId: "owner", displayName: "Owner", role: "owner", secondFactorPassed: true, csrfToken: "t" };

function fakeApi(features: unknown) {
  return {
    session: vi.fn(async () => (features === undefined ? base : { ...base, features })),
    conversations: vi.fn(async () => [{ id: "dm-echo", kind: "owner-dm", title: "echo", unread: 0, lastSeq: 0, lastMessageAt: null }]),
    messages: vi.fn(async () => []),
    agents: vi.fn(async () => [{ id: "a_echo", name: "echo", kind: "container", providerId: "fake", model: "m", status: "idle", dmId: "dm-echo", browser: true }]),
    browserDownloads: vi.fn(async () => ({ files: [], maxMb: 100 })), browserView: vi.fn(async () => ({ agentId: "a_echo", running: true, active: true, holder: "agent", since: "2026-12-05T10:00:00.000Z", helpPending: false, session: 1 })),
    people: vi.fn(async () => []),
    pauseState: vi.fn(async () => ({ paused: false })),
    requests: vi.fn(async () => ({ requests: [], openCount: 2 })),
    providers: vi.fn(async () => []),
    authMethods: vi.fn(async () => ({ google: false })),
    csrfToken: () => "t",
    version: vi.fn(async () => undefined),
    peerInvites: vi.fn(async () => [{ id: "inv_1", direction: "in", name: "ann", state: "code", code: "123 456" }]),
  } as unknown as Api & { requests: ReturnType<typeof vi.fn>; people: ReturnType<typeof vi.fn>; peerInvites: ReturnType<typeof vi.fn> };
}

describe("session features", () => {
  it("reads only a literal true as on", () => {
    expect(Api.features(undefined as never)).toEqual({ requests: false, files: false, browser: false, vault: false, vm: false, invites: false, exports: false, lan: false, tailscale: false, sharedAgents: false, drain: false });
    expect(Api.features({ ...base, features: { requests: "true", files: 1, browser: "yes", vault: "on", vm: "on", invites: "true", exports: "true", lan: "true", tailscale: "true", sharedAgents: "true", drain: "true" } } as never)).toEqual({ requests: false, files: false, browser: false, vault: false, vm: false, invites: false, exports: false, lan: false, tailscale: false, sharedAgents: false, drain: false });
    expect(Api.features({ ...base, features: { exports: 1 } } as never).exports).toBe(false);
    expect(Api.features({ ...base, features: { lan: 1 } } as never).lan).toBe(false);
    expect(Api.features({ ...base, features: { requests: true, files: true, browser: true, vault: true, vm: true, invites: true, exports: true, lan: true, tailscale: true, sharedAgents: true, drain: true } } as never)).toEqual({ requests: true, files: true, browser: true, vault: true, vm: true, invites: true, exports: true, lan: true, tailscale: true, sharedAgents: true, drain: true });
  });
  it.each([["missing", undefined], ["off", { requests: false, files: false }]])("never calls /api/requests when the field is %s, and shows no bell", async (_n, f) => {
    const api = fakeApi(f);
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    await waitFor(() => expect(api.people).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(api.requests).not.toHaveBeenCalled();
    expect(screen.queryByTestId("open-needs")).toBeNull();
  });
  it("D98: calls /api/peers/invites only when features.invites is on (off, it would answer 501 on every page)", async () => {
    const off = fakeApi({ requests: true, files: false });
    const r = render(<App api={off} EventSourceImpl={FakeES as never} pollMs={0} />);
    await waitFor(() => expect(off.people).toHaveBeenCalled());
    await new Promise((res) => setTimeout(res, 20));
    expect(off.peerInvites).not.toHaveBeenCalled();
    r.unmount();
    const on = fakeApi({ requests: true, files: false, invites: true });
    render(<App api={on} EventSourceImpl={FakeES as never} pollMs={0} />);
    await waitFor(() => expect(on.peerInvites).toHaveBeenCalled());
  });
  it("/needs with requests off has the owner-page header and a way back", async () => {
    window.history.pushState({}, "", "/needs");
    const api = fakeApi({ requests: false, files: false });
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    expect(await screen.findByTestId("needs-off")).toHaveTextContent("Requests aren't on this Orcie yet.");
    expect(screen.getByRole("heading", { name: /Needs you/ })).toBeTruthy();
    screen.getByTestId("back").click();
    await waitFor(() => expect(window.location.pathname).not.toBe("/needs"));
    expect(api.requests).not.toHaveBeenCalled();
  });
  it("calls /api/requests when the server says it serves it", async () => {
    const api = fakeApi({ requests: true, files: false });
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    await waitFor(() => expect(api.requests).toHaveBeenCalledWith({ state: "open" }));
    expect(await screen.findByTestId("open-needs")).toBeTruthy();
  });
  it("B3: no browser button, panel or browser call while features.browser is off, even for an agent with browser on", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    const api = fakeApi({ requests: false, files: false, browser: false }) as unknown as Api & { browserView: ReturnType<typeof vi.fn> };
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} twoFactor={{ enrolled: true }} />);
    await screen.findByTestId("chat-title");
    await new Promise((r) => setTimeout(r, 20));
    (await liveStream()).emit({ id: 1, type: "browser", agentId: "a_echo", state: { active: true, holder: "agent", since: "2026-12-05T10:00:00.000Z", helpPending: false, session: 1 } });
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId("browser-open")).toBeNull();
    expect(screen.queryByTestId("browser-panel")).toBeNull();
    expect(api.browserView).not.toHaveBeenCalled();
  });
  it("B3: with the browser on, the DM header has the button, and browsing opens the panel by itself once per session", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    const api = fakeApi({ requests: false, files: false, browser: true });
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} twoFactor={{ enrolled: true }} />);
    // The whole App renders here and the panel starts its live view (noVNC); with all 64 files running at once that took just
    // over the 5 s default once, so each wait gets the test's own budget instead of failing on load.
    const long = { timeout: 12_000 };
    const btn = await screen.findByTestId("browser-open", {}, long);
    expect(btn).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByTestId("browser-panel")).toBeNull();
    const stream = await liveStream();
    const ev = (id: number, session: number) => stream.emit({ id, type: "browser", agentId: "a_echo", state: { active: true, holder: "agent", since: "2026-12-05T10:00:00.000Z", helpPending: false, session } });
    ev(1, 1);
    expect(await screen.findByTestId("browser-panel", {}, long)).toBeTruthy();
    expect(screen.getByTestId("browser-open")).toHaveAttribute("aria-pressed", "true");
    screen.getByTestId("browser-close").click();
    await waitFor(() => expect(screen.queryByTestId("browser-panel")).toBeNull(), long);
    ev(2, 1); // same session: the owner closed it, so it stays closed
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByTestId("browser-panel")).toBeNull();
    ev(3, 2); // a new browsing session opens it again
    expect(await screen.findByTestId("browser-panel", {}, long)).toBeTruthy();
  }, 40_000);
});
