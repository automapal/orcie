import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Api, ApiError } from "../../src/api";
import { normalizeServerDrain, type ServerDrain } from "../../src/drain";
import { DrainBanner, drainErrorText } from "../../src/DrainBanner";
import { applyEvent, clearLive, initialState } from "../../src/stream-state";
import { openStream } from "../../src/stream-client";
import { setLocale } from "../../src/i18n";
import { App } from "../../src/App";

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

const drain = (o: Partial<ServerDrain> = {}): ServerDrain => ({ draining: true, running: [{ agentId: "a_echo", name: "Echo" }], ...o });

describe("#453 upgrade drain state", () => {
  it("normalizes the agreed shape, strips control characters, trims names and drops malformed entries", () => {
    expect(normalizeServerDrain({ draining: true, running: [{ agentId: "a_echo", name: "  Echo\u0007 " }, { agentId: "a_ada", name: "Ada" }] }))
      .toEqual({ draining: true, running: [{ agentId: "a_echo", name: "Echo" }, { agentId: "a_ada", name: "Ada" }] });
    expect(normalizeServerDrain({ draining: false, running: [{ agentId: "../x", name: "Bad" }, { agentId: "a_ok", name: "   " }, { agentId: "a_ok", name: "Ok" }, { agentId: "a_ok", name: "Again" }, null] }))
      .toEqual({ draining: false, running: [{ agentId: "a_ok", name: "Ok" }] });
    expect(normalizeServerDrain({ draining: true })).toEqual({ draining: true, running: [] });
    expect(normalizeServerDrain({ draining: true, running: [{ agentId: "a_long", name: "x".repeat(100) }] })?.running[0]?.name).toHaveLength(80);
    for (const bad of [null, "yes", {}, { draining: "yes" }, { draining: 1 }]) expect(normalizeServerDrain(bad)).toBeUndefined();
    expect(Api.features({ features: { drain: true } } as never).drain).toBe(true);
    expect(Api.features({ features: {} } as never).drain).toBe(false);
  });

  it("stream state: server-drain sets the latest state, clears with draining false, ignores malformed, and survives clearLive", () => {
    const ev = (id: number, o: Record<string, unknown>) => ({ id, type: "server-drain", ...o }) as never;
    let s = applyEvent(initialState(), ev(1, { draining: true, running: [{ agentId: "a_echo", name: "Echo" }] }));
    expect(s.serverDrain).toEqual({ draining: true, running: [{ agentId: "a_echo", name: "Echo" }] });
    expect(s.lastEventId).toBe(1);
    s = applyEvent(s, ev(2, { draining: true, running: [{ agentId: "a_ada", name: "Ada" }, { agentId: "a_echo", name: "Echo" }] }));
    expect(s.serverDrain?.running.map((r) => r.name)).toEqual(["Ada", "Echo"]);
    s = applyEvent(s, ev(3, { draining: false, running: [] }));
    expect(s.serverDrain).toEqual({ draining: false, running: [] });
    const kept = applyEvent(s, ev(4, { draining: "yes", running: [] }));
    expect(kept.serverDrain).toEqual({ draining: false, running: [] });
    expect(clearLive(kept).serverDrain).toEqual({ draining: false, running: [] });
  });

  it("openStream passes a server-drain event on only when its event id is valid", () => {
    class FakeES {
      static last: FakeES;
      onmessage: ((e: { data: string; lastEventId?: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      onopen: (() => void) | null = null;
      constructor(public url: string) { FakeES.last = this; }
      close() { /* */ }
    }
    const onEvent = vi.fn();
    openStream({ EventSourceImpl: FakeES as never, onEvent });
    FakeES.last.onmessage?.({ data: JSON.stringify({ id: 7, type: "server-drain", draining: true, running: [{ agentId: "a_echo", name: "Echo" }] }) });
    expect(onEvent).toHaveBeenCalledWith(expect.objectContaining({ id: 7, type: "server-drain", draining: true }));
    onEvent.mockClear();
    FakeES.last.onmessage?.({ data: JSON.stringify({ type: "server-drain", draining: true }) });
    FakeES.last.onmessage?.({ data: JSON.stringify({ id: 0, type: "server-drain", draining: true }) });
    expect(onEvent).not.toHaveBeenCalled();
  });

  it("api: GET /api/drain reads the status (404/501 mean no drain), POST /api/drain/skip sends CSRF and {}", async () => {
    const calls: { url: string; method: string; body: string; csrf?: string }[] = [];
    const session = { personId: "owner", displayName: "Owner", role: "owner", secondFactorPassed: true, csrfToken: "tok_1" };
    const responses: Array<{ status: number; body?: unknown }> = [
      { status: 200, body: session },
      { status: 200, body: { draining: true, running: [{ agentId: "a_echo", name: "Echo" }] } },
      { status: 404 },
      { status: 501 },
      { status: 202, body: { draining: false, running: [] } },
      { status: 409, body: { error: "Orcie is not updating", code: "not_draining" } },
    ];
    const f = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const r = responses.shift()!;
      const headers = (init?.headers ?? {}) as Record<string, string>;
      calls.push({ url: String(url), method: init?.method ?? "GET", body: String(init?.body ?? ""), csrf: headers["X-CSRF-Token"] });
      return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status, headers: { "Content-Type": "application/json" } });
    });
    const api = new Api({ fetch: f as unknown as typeof fetch });
    await api.session();
    expect(await api.drainStatus()).toEqual({ draining: true, running: [{ agentId: "a_echo", name: "Echo" }] });
    expect(await api.drainStatus()).toBeUndefined();
    expect(await api.drainStatus()).toBeUndefined();
    await api.skipDrain();
    expect(calls.map((c) => [c.method, c.url])).toEqual([
      ["GET", "/api/session"],
      ["GET", "/api/drain"],
      ["GET", "/api/drain"],
      ["GET", "/api/drain"],
      ["POST", "/api/drain/skip"],
    ]);
    expect(calls.at(-1)).toMatchObject({ method: "POST", url: "/api/drain/skip", body: "{}", csrf: "tok_1" });
    await expect(api.skipDrain()).rejects.toMatchObject({ status: 409, code: "not_draining" });
  });
});

describe("#453 DrainBanner", () => {
  it("shows the running count (singular/plural), the names still working, and Update now with a busy state", async () => {
    const { rerender } = render(<DrainBanner state={{ draining: false, running: [] }} onSkip={async () => undefined} />);
    expect(screen.queryByTestId("drain-banner")).toBeNull();

    let finish: () => void = () => undefined;
    const onSkip = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    rerender(<DrainBanner state={drain()} onSkip={onSkip} />);
    expect(screen.getByTestId("drain-banner")).toHaveTextContent("Updating Orcie, waiting for 1 running turn");
    expect(screen.getByTestId("drain-banner-running")).toHaveTextContent("Still working: Echo");
    const button = screen.getByTestId("drain-banner-skip");
    expect(button).toHaveTextContent("Update now");
    fireEvent.click(button);
    // #241 [automapal-orcie-fe]: busy, it stays focusable (aria-disabled) and a second press does nothing.
    await waitFor(() => expect(button).toHaveAttribute("aria-disabled", "true"));
    fireEvent.click(button);
    expect(button).toHaveTextContent("Updating…");
    expect(onSkip).toHaveBeenCalledTimes(1);
    act(() => finish());
    await waitFor(() => expect(button).toHaveAttribute("aria-disabled", "false"));

    rerender(<DrainBanner state={drain({ running: [{ agentId: "a_echo", name: "Echo" }, { agentId: "a_ada", name: "Ada" }] })} onSkip={onSkip} />);
    expect(screen.getByTestId("drain-banner")).toHaveTextContent("Updating Orcie, waiting for 2 running turns");
    expect(screen.getByTestId("drain-banner-running")).toHaveTextContent("Still working: Echo, Ada");
  });

  it("shows a refusal without a two-step prompt and words 501 and generic failures", async () => {
    const onSkip = vi.fn(async () => { throw new ApiError(403, "2fa_required"); });
    render(<DrainBanner state={drain({ running: [] })} onSkip={onSkip} />);
    fireEvent.click(screen.getByTestId("drain-banner-skip"));
    const error = await screen.findByTestId("drain-banner-error");
    expect(error).toHaveTextContent("You are not allowed to do that.");
    expect(error.textContent).not.toMatch(/two-factor/i);
    expect(drainErrorText(new ApiError(501, "not_implemented"))).toBe("This server can't do that yet.");
    expect(drainErrorText(new Error("network"))).toBe("Could not update now. Try again.");
  });

  it("is translated in zh-CN and supports the phone test id", () => {
    act(() => setLocale("zh-CN"));
    render(<DrainBanner state={drain({ running: [{ agentId: "a_echo", name: "Echo" }, { agentId: "a_ada", name: "Ada" }] })} onSkip={async () => undefined} testId="drain-banner-phone" />);
    expect(screen.getByTestId("drain-banner-phone")).toHaveTextContent("正在更新 Orcie，等待 2 个运行中的回合");
    expect(screen.getByTestId("drain-banner-phone-running")).toHaveTextContent("仍在工作：Echo，Ada");
    expect(screen.getByTestId("drain-banner-phone-skip")).toHaveTextContent("立即更新");
  });
});

describe("#453 App integration", () => {
  it("reads GET /api/drain at load, follows server-drain live events, and hides on Update now", async () => {
    class FakeES {
      static last: FakeES | undefined;
      onmessage: ((e: { data: string; lastEventId?: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      onopen: (() => void) | null = null;
      constructor(public url: string) { FakeES.last = this; }
      close() { /* */ }
      emit(o: unknown) { this.onmessage?.({ data: JSON.stringify(o) }); }
    }
    window.history.pushState({}, "", "/c/dm-echo");
    const session = { personId: "owner", displayName: "Owner", role: "owner", secondFactorPassed: true, csrfToken: "t", features: { drain: true } };
    const drainStatus = vi.fn(async () => drain());
    const skipDrain = vi.fn(async () => undefined);
    const api = {
      session: vi.fn(async () => session),
      conversations: vi.fn(async () => [{ id: "dm-echo", kind: "owner-dm", title: "echo", unread: 0, lastSeq: 0, lastMessageAt: null }]),
      messages: vi.fn(async () => []),
      agents: vi.fn(async () => []), people: vi.fn(async () => []),
      providers: vi.fn(async () => []), authMethods: vi.fn(async () => ({ google: false })),
      pauseState: vi.fn(async () => ({ paused: false })), drainStatus, skipDrain,
      version: vi.fn(async () => undefined), csrfToken: () => "t",
      activity: vi.fn(async () => []), roomMembers: vi.fn(async () => ({ agents: [], people: [] })),
      markRead: vi.fn(async () => undefined),
    } as never;
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    expect(await screen.findByTestId("drain-banner")).toHaveTextContent("Updating Orcie, waiting for 1 running turn");
    expect(screen.getByTestId("drain-banner-running")).toHaveTextContent("Still working: Echo");
    expect(drainStatus).toHaveBeenCalled();

    await waitFor(() => expect(FakeES.last).toBeInstanceOf(FakeES));
    const es = FakeES.last!;
    act(() => es.emit({ id: 1, type: "server-drain", draining: true, running: [{ agentId: "a_echo", name: "Echo" }, { agentId: "a_ada", name: "Ada" }] }));
    await waitFor(() => expect(screen.getByTestId("drain-banner")).toHaveTextContent("waiting for 2 running turns"));
    expect(screen.getByTestId("drain-banner-running")).toHaveTextContent("Still working: Echo, Ada");

    act(() => es.emit({ id: 2, type: "server-drain", draining: false, running: [] }));
    await waitFor(() => expect(screen.queryByTestId("drain-banner")).toBeNull());

    act(() => es.emit({ id: 3, type: "server-drain", draining: true, running: [{ agentId: "a_ada", name: "Ada" }] }));
    expect(await screen.findByTestId("drain-banner")).toHaveTextContent("waiting for 1 running turn");
    fireEvent.click(screen.getByTestId("drain-banner-skip"));
    await waitFor(() => expect(skipDrain).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByTestId("drain-banner")).toBeNull());
  });

  it("treats POST /api/drain/skip 409 not_draining as no drain: clears the banner and reads GET /api/drain again", async () => {
    class FakeES {
      onmessage: ((e: { data: string; lastEventId?: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      onopen: (() => void) | null = null;
      constructor(public url: string) { /* */ }
      close() { /* */ }
    }
    window.history.pushState({}, "", "/c/dm-echo");
    const drainStatus = vi.fn()
      .mockResolvedValueOnce(drain({ running: [{ agentId: "a_echo", name: "Echo" }, { agentId: "a_ada", name: "Ada" }] }))
      .mockResolvedValueOnce({ draining: false, running: [] });
    const skipDrain = vi.fn(async () => { throw new ApiError(409, "not_draining"); });
    const api = {
      session: vi.fn(async () => ({ personId: "owner", displayName: "Owner", role: "owner", secondFactorPassed: true, csrfToken: "t", features: { drain: true } })),
      conversations: vi.fn(async () => [{ id: "dm-echo", kind: "owner-dm", title: "echo", unread: 0, lastSeq: 0, lastMessageAt: null }]),
      messages: vi.fn(async () => []), agents: vi.fn(async () => []), people: vi.fn(async () => []),
      providers: vi.fn(async () => []), authMethods: vi.fn(async () => ({ google: false })),
      pauseState: vi.fn(async () => ({ paused: false })), drainStatus, skipDrain,
      version: vi.fn(async () => undefined), csrfToken: () => "t",
      activity: vi.fn(async () => []), roomMembers: vi.fn(async () => ({ agents: [], people: [] })),
      markRead: vi.fn(async () => undefined),
    } as never;
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    expect(await screen.findByTestId("drain-banner")).toHaveTextContent("waiting for 2 running turns");
    fireEvent.click(screen.getByTestId("drain-banner-skip"));
    await waitFor(() => expect(skipDrain).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByTestId("drain-banner")).toBeNull());
    await waitFor(() => expect(drainStatus).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId("drain-banner-error")).toBeNull();
  });

  it("an older server without features.drain gets no GET /api/drain (no 404 console error), but a live server-drain event still shows the banner", async () => {
    class FakeES {
      static last: FakeES | undefined;
      onmessage: ((e: { data: string; lastEventId?: string }) => void) | null = null;
      onerror: (() => void) | null = null;
      onopen: (() => void) | null = null;
      constructor(public url: string) { FakeES.last = this; }
      close() { /* */ }
      emit(o: unknown) { this.onmessage?.({ data: JSON.stringify(o) }); }
    }
    window.history.pushState({}, "", "/c/dm-echo");
    const drainStatus = vi.fn(async () => drain());
    const api = {
      session: vi.fn(async () => ({ personId: "owner", displayName: "Owner", role: "owner", secondFactorPassed: true, csrfToken: "t" })),
      conversations: vi.fn(async () => [{ id: "dm-echo", kind: "owner-dm", title: "echo", unread: 0, lastSeq: 0, lastMessageAt: null }]),
      messages: vi.fn(async () => []), agents: vi.fn(async () => []), people: vi.fn(async () => []),
      providers: vi.fn(async () => []), authMethods: vi.fn(async () => ({ google: false })),
      pauseState: vi.fn(async () => ({ paused: false })), drainStatus,
      version: vi.fn(async () => undefined), csrfToken: () => "t",
      activity: vi.fn(async () => []), roomMembers: vi.fn(async () => ({ agents: [], people: [] })),
      markRead: vi.fn(async () => undefined),
    } as never;
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    expect(await screen.findByTestId("message-list")).toBeInTheDocument();
    expect(drainStatus).not.toHaveBeenCalled();
    expect(screen.queryByTestId("drain-banner")).toBeNull();
    await waitFor(() => expect(FakeES.last).toBeInstanceOf(FakeES));
    act(() => FakeES.last!.emit({ id: 1, type: "server-drain", draining: true, running: [{ agentId: "a_echo", name: "Echo" }] }));
    expect(await screen.findByTestId("drain-banner")).toHaveTextContent("Updating Orcie, waiting for 1 running turn");
  });
});
