// #1794 slice 5b [automapal-orcie-fe-3]: let in and delete change an attachment's state with no per-message event, only room_changed
// for the room. The open room's messages are read again on it (and right after the owner's own Let in), so the card says the file is
// ready without a reload; a room_changed for another room doesn't read the open one.
// Fails on main: room_changed only refetched the room list there, so the card stayed "held".
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/App";
import type { Api } from "../../src/api";
import { setLocale } from "../../src/i18n";

class FakeES {
  static last: FakeES | undefined;
  onmessage: ((e: { data: string }) => void) | null = null; onerror = null; onopen = null;
  constructor(public url: string) { FakeES.last = this; }
  close() { /* */ }
  emit(o: unknown) { this.onmessage?.({ data: JSON.stringify(o) }); }
}
afterEach(() => { act(() => setLocale("en")); localStorage.clear(); window.history.replaceState({}, "", "/"); FakeES.last = undefined; vi.restoreAllMocks(); });

const B = "a".repeat(32);
const S = "b".repeat(32);
const F = "f_" + "A".repeat(22);
const room = { id: "r1", kind: "room", title: "Sales", unread: 0, lastSeq: 3, lastMessageAt: null, memberIds: [], lastPreview: "" };
const msg = (state: string) => ({
  seq: 3, conversationId: "r1", senderId: `guest:${B}:${S}`, senderName: "Wei", senderRole: "guest", text: "see file",
  createdAt: "2026-12-13T10:00:00.000Z", tainted: true, channel: { bindingId: B, groupLabel: "G1 sales", entryLabel: "Team chat" },
  attachments: [{ id: F, url: `/api/files/${F}`, contentType: "application/pdf", name: "price list.pdf", size: 2048, state, origin: { senderRole: "guest", bindingId: B }, tainted: true }],
});

function fakeApi() {
  let state = "held";
  const api = {
    session: vi.fn(async () => ({ personId: "o", displayName: "Owner", role: "owner", status: "approved", canSend: true, secondFactorPassed: true, csrfToken: "t" })),
    conversations: vi.fn(async () => [room]), messages: vi.fn(async () => [msg(state)]),
    agents: vi.fn(async () => []), people: vi.fn(async () => []), activity: vi.fn(async () => []),
    authMethods: vi.fn(async () => ({ google: false })), peers: vi.fn(async () => ({ peers: [], codes: [] })), providers: vi.fn(async () => []),
    version: vi.fn(async () => ({ version: "dev" })), csrfToken: () => "t",
    letInHeldFile: vi.fn(async () => { state = "ready"; }), deleteHeldFile: vi.fn(async () => { state = "blocked"; }),
  };
  return { api: api as unknown as Api, raw: api, set: (s: string) => { state = s; } };
}

const card = () => screen.getByTestId("attachment");

describe("#1794 room_changed reads the open room's messages again", () => {
  it("a let in elsewhere (the held list, another tab) turns the card ready; another room's event reads nothing", async () => {
    window.history.replaceState({}, "", "/c/r1");
    const f = fakeApi();
    render(<App api={f.api} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner canSend />);
    await waitFor(() => expect(card()).toHaveAttribute("data-state", "held"), { timeout: 10_000 });
    const before = f.raw.messages.mock.calls.length;
    await act(async () => { FakeES.last!.emit({ id: 1, type: "room_changed", conversationId: "r9" }); });
    expect(f.raw.messages.mock.calls.length).toBe(before);
    f.set("ready");
    await act(async () => { FakeES.last!.emit({ id: 2, type: "room_changed", conversationId: "r1" }); });
    await waitFor(() => expect(card()).toHaveAttribute("data-state", "ready"), { timeout: 10_000 });
    expect(f.raw.messages).toHaveBeenLastCalledWith("r1");
  }, 30_000);

  it("the owner's own Let in on the line turns the card ready without waiting for the event", async () => {
    window.history.replaceState({}, "", "/c/r1");
    const f = fakeApi();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<App api={f.api} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner canSend />);
    await waitFor(() => expect(card()).toHaveAttribute("data-state", "held"), { timeout: 10_000 });
    fireEvent.click(screen.getByTestId("attachment-let-in"));
    await waitFor(() => expect(card()).toHaveAttribute("data-state", "ready"), { timeout: 10_000 });
    expect(f.raw.letInHeldFile).toHaveBeenCalledWith(B, F);
  }, 30_000);
});
