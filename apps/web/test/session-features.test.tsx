// GET /api/session `features` (finding 1 on #23): the page calls an optional route group only when the server says it serves it,
// so a route that would answer 501 is never called and never logs a console error.
import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
import { Api } from "../src/api";

class FakeES { onmessage = null; onerror = null; onopen = null; constructor(public url: string) {} close() { /* */ } }
const base = { personId: "owner", displayName: "Owner", role: "owner", secondFactorPassed: true, csrfToken: "t" };

function fakeApi(features: unknown) {
  return {
    session: vi.fn(async () => (features === undefined ? base : { ...base, features })),
    conversations: vi.fn(async () => [{ id: "dm-echo", kind: "owner-dm", title: "echo", unread: 0, lastSeq: 0, lastMessageAt: null }]),
    messages: vi.fn(async () => []),
    agents: vi.fn(async () => []),
    people: vi.fn(async () => []),
    pauseState: vi.fn(async () => ({ paused: false })),
    requests: vi.fn(async () => ({ requests: [], openCount: 2 })),
    providers: vi.fn(async () => []),
    authMethods: vi.fn(async () => ({ google: false })),
    csrfToken: () => "t",
  } as unknown as Api & { requests: ReturnType<typeof vi.fn>; people: ReturnType<typeof vi.fn> };
}

describe("session features", () => {
  it("reads only a literal true as on", () => {
    expect(Api.features(undefined as never)).toEqual({ requests: false, files: false });
    expect(Api.features({ ...base, features: { requests: "true", files: 1 } } as never)).toEqual({ requests: false, files: false });
    expect(Api.features({ ...base, features: { requests: true, files: true } } as never)).toEqual({ requests: true, files: true });
  });
  it.each([["missing", undefined], ["off", { requests: false, files: false }]])("never calls /api/requests when the field is %s, and shows no bell", async (_n, f) => {
    const api = fakeApi(f);
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    await waitFor(() => expect(api.people).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(api.requests).not.toHaveBeenCalled();
    expect(screen.queryByTestId("open-needs")).toBeNull();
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
});
