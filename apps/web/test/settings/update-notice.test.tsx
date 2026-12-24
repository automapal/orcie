import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { App } from "../../src/App";
import { pageIsStale } from "../../src/version";

// This page "was built" from commit 1111111…; the server runs 2222222… after an update.
vi.mock("../../src/version", async (orig) => ({ ...(await orig<typeof import("../../src/version")>()), WEB_COMMIT: "1111111aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }));
import { ApiError, SignedOutError, type Api } from "../../src/api";

class FakeES {
  static last: FakeES;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onopen: (() => void) | null = null;
  constructor(public url: string) { FakeES.last = this; }
  close() { /* */ }
  emit(o: unknown) { this.onmessage?.({ data: JSON.stringify(o) }); }
}
const session = { personId: "owner", displayName: "Owner", role: "owner", secondFactorPassed: true, csrfToken: "t" };
const convs = [
  { id: "dm-echo", kind: "owner-dm", title: "echo", unread: 0, lastSeq: 1, lastMessageAt: null },
  { id: "room1", kind: "room", title: "Team", unread: 0, lastSeq: 0, lastMessageAt: null },
];
const m = (seq: number, text: string, extra = {}) => ({ conversationId: "dm-echo", seq, senderId: "owner", senderName: "Owner", senderRole: "owner", text, createdAt: "2026-12-03T10:00:00Z", attachments: [], lastReplyAt: null, ...extra });

function fakeApi(over: Partial<Record<keyof Api, unknown>> = {}) {
  return {
    session: vi.fn(async () => session),
    conversations: vi.fn(async () => convs),
    messages: vi.fn(async () => [m(1, "hello there")]),
    postMessage: vi.fn(async () => ({ message: m(2, "x") })),
    providers: vi.fn(async () => [{ id: "fake", label: "Echo", signedIn: true }]),
    modelsByProvider: vi.fn(async () => [{ id: "claude", name: "Claude", signedIn: true, models: ["sonnet", "opus", "haiku"], defaultModel: "sonnet" }]),
    agents: vi.fn(async () => []),
    stopAgent: vi.fn(async () => undefined),
    authMethods: vi.fn(async () => ({ google: false })),
    updateAgent: vi.fn(async () => { throw new Error("not stubbed"); }),
    csrfToken: () => "t",
    ...over,
  } as unknown as Api;
}

describe("pageIsStale", () => {
  it("is true only when both commits are known and differ", () => {
    expect(pageIsStale({ version: "0.0.54", build: "2222222" }, "1111111aaaa")).toBe(true);
    expect(pageIsStale({ version: "0.0.54", build: "1111111" }, "1111111aaaa")).toBe(false);
    expect(pageIsStale({ version: "0.0.54" }, "1111111aaaa")).toBe(false);
    expect(pageIsStale({ version: "0.0.54", build: "2222222" }, "")).toBe(false);
    expect(pageIsStale(undefined, "1111111aaaa")).toBe(false);
  });
});

describe("App after an update", () => {
  it("offers a reload when the server runs a newer build, above the page and in the sidebar footer", async () => {
    const api = fakeApi({ version: vi.fn(async () => ({ version: "0.0.54", build: "2222222" })) });
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} />);
    const live = await screen.findByTestId("update-available-live"); // board #232: a status there before the notice
    expect(live).toHaveAttribute("role", "status");
    expect(await screen.findByTestId("update-available")).toHaveTextContent("Orcie was updated to 0.0.54");
    expect(screen.getByTestId("update-available-live")).toBe(live);
    // Only the words are live; the Reload button is outside the status (#4719, covers #1071's case).
    expect(screen.getByTestId("update-available")).not.toHaveAttribute("role");
    expect(live.contains(screen.getByTestId("update-available-text"))).toBe(true);
    expect(live).toHaveTextContent("Orcie was updated to 0.0.54");
    expect(screen.getByTestId("update-reload").closest("[role=status]")).toBeNull();
    expect(screen.getByTestId("update-reload")).toHaveTextContent("Reload");
    expect(screen.getByTestId("update-line")).toHaveTextContent("Update ready: reload");
  });
  it("says nothing when the page and the server are the same build, or for a member", async () => {
    const same = vi.fn(async () => ({ version: "0.0.53", build: "1111111" }));
    const { unmount } = render(<App api={fakeApi({ version: same })} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} />);
    await screen.findByText("echo"); await waitFor(() => expect(same).toHaveBeenCalled());
    expect(screen.queryByTestId("update-available")).toBeNull(); expect(screen.queryByTestId("update-line")).toBeNull();
    expect(screen.getByTestId("update-available-live").textContent).toBe(""); // there, but says nothing
    unmount();
    const member = vi.fn(async () => ({ version: "0.0.54", build: "2222222" }));
    render(<App api={fakeApi({ version: member })} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner={false} />);
    await screen.findByText("echo");
    expect(member).not.toHaveBeenCalled();
    expect(screen.queryByTestId("update-available")).toBeNull();
  });
});
