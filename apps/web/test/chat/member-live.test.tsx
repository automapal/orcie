// What a member's open page does when the owner changes their access (owner decision, Dec 7): no reload needed.
// The page follows the session's canSend and the room list on its own five-second check, and looks again after a refused post.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Root } from "../../src/Root";
import { ApiError, type Api } from "../../src/api";

class FakeES { onmessage = null; onerror = null; onopen = null; constructor(public url: string) {} close() { /* */ } }
afterEach(() => { window.history.replaceState({}, "", "/"); });

const room = (id: string, title: string) => ({ id, kind: "room", title, unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: [] });

function liveApi(opts: { role?: string; canSend?: () => boolean | undefined; rooms?: () => unknown[]; post?: () => Promise<unknown> }) {
  const session = vi.fn(async () => {
    const c = opts.canSend?.();
    return { personId: "m", displayName: "Mia", role: opts.role ?? "member", status: "approved", secondFactorPassed: true, csrfToken: "t", ...(c === undefined ? {} : { canSend: c }) };
  });
  return {
    session,
    conversations: vi.fn(async () => opts.rooms ? opts.rooms() : [room("room1", "General")]),
    messages: vi.fn(async () => []),
    agents: vi.fn(async () => []),
    people: vi.fn(async () => []),
    authMethods: vi.fn(async () => ({ google: false })),
    peers: vi.fn(async () => []),
    providers: vi.fn(async () => []),
    version: vi.fn(async () => ({ version: "dev" })),
    twoFactorStatus: vi.fn(async () => { throw new ApiError(404); }),
    onSecondFactorRequired: () => () => undefined,
    postMessage: vi.fn(opts.post ?? (async () => ({}))),
    csrfToken: () => "t",
  } as unknown as Api & { session: ReturnType<typeof vi.fn>; conversations: ReturnType<typeof vi.fn> };
}
const mount = (api: Api, pollMs = 0) => {
  window.history.replaceState({}, "", "/c/room1");
  return render(<Root api={api} EventSourceImpl={FakeES as never} pollMs={pollMs} versionPollMs={0} />);
};

describe("the session's canSend, read for real", () => {
  it("a member the session says may post gets a composer, and one it says may not gets the note", async () => {
    const yes = mount(liveApi({ canSend: () => true }));
    expect(await screen.findByTestId("composer-input")).toBeInTheDocument();
    expect(screen.queryByTestId("read-only-note")).toBeNull();
    yes.unmount();
    mount(liveApi({ canSend: () => false }));
    expect(await screen.findByTestId("read-only-note")).toBeInTheDocument();
  });
  it("the owner's session has no canSend and the owner always has a composer", async () => {
    mount(liveApi({ role: "owner" }));
    expect(await screen.findByTestId("composer-input")).toBeInTheDocument();
    expect(screen.queryByTestId("read-only-note")).toBeNull();
  });
});

describe("a member's open page follows the owner's changes", () => {
  it("canSend going from true to false shows the note without a reload, and back brings the composer", async () => {
    let may = true;
    mount(liveApi({ canSend: () => may }), 25);
    expect(await screen.findByTestId("composer-input")).toBeInTheDocument();
    may = false;
    expect(await screen.findByTestId("read-only-note", {}, { timeout: 15_000 })).toBeInTheDocument();
    expect(screen.queryByTestId("composer-input")).toBeNull();
    may = true;
    expect(await screen.findByTestId("composer-input", {}, { timeout: 15_000 })).toBeInTheDocument();
  });
  it("a room dropped from the member's list leaves the sidebar without a reload", async () => {
    let list = [room("room1", "General"), room("room2", "Design")];
    mount(liveApi({ canSend: () => true, rooms: () => list }), 25);
    expect(await screen.findByText("Design")).toBeInTheDocument();
    list = [room("room1", "General")];
    await waitFor(() => expect(screen.queryByText("Design")).toBeNull(), { timeout: 15_000 });
    expect(screen.getAllByText("General").length).toBeGreaterThan(0);
  });
  it("a room that is added shows up too", async () => {
    let list = [room("room1", "General")];
    mount(liveApi({ canSend: () => true, rooms: () => list }), 25);
    await screen.findByTestId("composer-input");
    list = [room("room1", "General"), room("room3", "Plans")];
    expect(await screen.findByText("Plans", {}, { timeout: 15_000 })).toBeInTheDocument();
  });
  it("the owner's page does not ask for the room list on the check", async () => {
    const api = liveApi({ role: "owner" });
    mount(api, 25);
    await screen.findByTestId("composer-input");
    const before = api.conversations.mock.calls.length;
    await new Promise((r) => setTimeout(r, 150));
    expect(api.session.mock.calls.length).toBeGreaterThan(2);
    expect(api.conversations.mock.calls.length).toBe(before);
  });
  it("after a refused post the page asks the session again, so the note shows even with the 5-second check off", async () => {
    let may = true;
    const api = liveApi({ canSend: () => may });
    (api as unknown as { postMessage: unknown }).postMessage = vi.fn(async () => { may = false; const e = new ApiError(403); (e as unknown as { code: string }).code = "cannot_send"; throw e; });
    mount(api, 0);
    const box = await screen.findByTestId("composer-input");
    fireEvent.change(box, { target: { value: "hello" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(await screen.findByTestId("read-only-note", {}, { timeout: 15_000 })).toBeInTheDocument();
    expect(screen.getByTestId("read-only-note")).not.toHaveTextContent("Try again");
  });
});
