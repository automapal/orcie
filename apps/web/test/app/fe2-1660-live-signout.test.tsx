// #1660 slice 4 [automapal-orcie-fe-2]: App wires the live view's 1008 "signed_out" close to its sign-in page
// (App.tsx `setLiveSignedOut(goSignedOut)`). The live view is started with no `onSignedOut` of its own, as
// BrowserPanel starts it, so only App's hook can take the page to sign-in. docs/design/d1660-sessions.md §5.
import { act, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { App } from "../../src/App";
import type { Api } from "../../src/api";
import { startLive, type GatedChannel, type LiveStatus, type RfbCtor, type SocketLike } from "../../src/browser/live";

class FakeES {
  onmessage: ((e: { data: string }) => void) | null = null; onerror: (() => void) | null = null; onopen: (() => void) | null = null;
  constructor(public url: string) { /* */ }
  close() { /* */ }
}
class FakeSocket implements SocketLike {
  binaryType = ""; protocol = ""; readyState = 1;
  onopen: ((e: Event) => void) | null = null; onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: ((e: Event) => void) | null = null; onclose: ((e: CloseEvent) => void) | null = null;
  send() { /* */ } close() { /* */ }
}
const session = { personId: "owner", displayName: "Owner", role: "owner", secondFactorPassed: true, csrfToken: "t" };
const convs = [{ id: "dm-echo", kind: "owner-dm", title: "echo", unread: 0, lastSeq: 0, lastMessageAt: null }];
const api = () => ({
  session: vi.fn(async () => session), conversations: vi.fn(async () => convs), messages: vi.fn(async () => []),
  providers: vi.fn(async () => []), modelsByProvider: vi.fn(async () => []), agents: vi.fn(async () => []),
  authMethods: vi.fn(async () => ({ google: false })), csrfToken: () => "t", version: vi.fn(async () => ({ version: "0.0.53", build: "x" })),
} as unknown as Api);

async function liveClosedWith(code: number, reason: string) {
  const listeners: Record<string, (e: Event) => void> = {};
  let ws: FakeSocket | undefined;
  const rfb = { viewOnly: true, scaleViewport: false, background: "", focusOnClick: false, qualityLevel: 6, compressionLevel: 2, disconnect: vi.fn(), addEventListener: (t: string, fn: (e: Event) => void) => { listeners[t] = fn; } };
  const Rfb = vi.fn(function (this: unknown, _t: HTMLElement, _c: GatedChannel) { return rfb; }) as unknown as RfbCtor;
  const statuses: LiveStatus[] = [];
  startLive(document.createElement("div"), "/api/agents/a_1/browser/live", false, (s) => statuses.push(s), {
    loadRfb: async () => Rfb, openSocket: () => (ws = new FakeSocket()), setTimer: () => ({}), clearTimer: () => undefined,
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  act(() => {
    listeners["connect"]!(new Event("connect"));
    ws!.onclose?.({ code, reason } as CloseEvent);
    listeners["disconnect"]!(Object.assign(new Event("disconnect"), { detail: { clean: true } }));
  });
  return statuses;
}

describe("App: a live view closed as signed out", () => {
  it("1008 signed_out takes the signed-in app to the sign-in page", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    render(<App api={api()} EventSourceImpl={FakeES as never} pollMs={0} />);
    expect(await screen.findByTestId("conversation-list")).toBeInTheDocument();
    const statuses = await liveClosedWith(1008, "signed_out");
    expect(statuses.at(-1)).toEqual({ kind: "shots" });
    expect(await screen.findByTestId("signed-out")).toBeInTheDocument();
    expect(screen.queryByTestId("conversation-list")).toBeNull();
  });
  it("any other close leaves the app signed in", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    render(<App api={api()} EventSourceImpl={FakeES as never} pollMs={0} />);
    expect(await screen.findByTestId("conversation-list")).toBeInTheDocument();
    await liveClosedWith(1008, "policy");
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.queryByTestId("signed-out")).toBeNull();
    expect(screen.getByTestId("conversation-list")).toBeInTheDocument();
  });
});
