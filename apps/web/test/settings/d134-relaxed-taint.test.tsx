// D134 (owner): in relaxed mode the web doesn't warn about outside content. The turn is still stored tainted (the audit and the
// turn rules don't change); only the "read outside content" chip and CallDetail's untrusted-content line are hidden, and they
// come back once relaxed is off for the chat.
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CallDetail, DetailLoader, RelaxedHere } from "../../src/CallDetail";
import { MessagePane } from "../../src/MessagePane";
import { App } from "../../src/App";
import { relaxedChatOf, type ActivityDetail, type Api } from "../../src/api";
import type { MessageView } from "../../src/contract";

const msg = (seq: number, extra: Partial<MessageView> = {}): MessageView => ({
  conversationId: "r", seq, senderId: "a1", senderName: "Echo", senderRole: "agent",
  text: `text ${seq}`, createdAt: "2026-12-16T10:00:00Z", attachments: [], ...extra,
});
const detail: ActivityDetail = { input: "{}", inputBytes: 2, inputTruncated: false, output: "page", outputBytes: 4, outputTruncated: false, withheld: false };

describe("D134: no outside-content warnings while relaxed here", () => {
  // The first message has a header, the second (same sender, soon after) doesn't: the chip shows in both places.
  const pane = (relaxed: boolean | undefined) => {
    const ui = <MessagePane conversationId="r" messages={[msg(1, { tainted: true }), msg(2, { tainted: true })]} isOwner />;
    return relaxed === undefined ? ui : <RelaxedHere.Provider value={relaxed}>{ui}</RelaxedHere.Provider>;
  };
  it("the chip shows on a tainted post when the chat isn't relaxed (and outside any chat)", () => {
    const { rerender } = render(pane(undefined));
    expect(screen.getAllByTestId("post-tainted")).toHaveLength(2);
    rerender(pane(false));
    expect(screen.getAllByTestId("post-tainted")).toHaveLength(2);
    expect(screen.getAllByTestId("post-tainted")[0]).toHaveTextContent("read outside content");
  });
  it("hides the chip while relaxed, and shows it again once relaxed is off", () => {
    const { rerender } = render(pane(true));
    expect(screen.getAllByTestId("message")).toHaveLength(2);
    expect(screen.queryByTestId("post-tainted")).toBeNull();
    rerender(pane(false));
    expect(screen.getAllByTestId("post-tainted")).toHaveLength(2);
  });

  const call = (relaxed: boolean, tainted: boolean) => render(
    <DetailLoader.Provider value={async () => detail}><RelaxedHere.Provider value={relaxed}>
      <CallDetail id={1} tool="WebFetch" hasDetail tainted={tainted} />
    </RelaxedHere.Provider></DetailLoader.Provider>);
  it("CallDetail warns about a tainted call when not relaxed", async () => {
    call(false, true);
    fireEvent.click(screen.getByTestId("call-detail-toggle"));
    const line = await screen.findByTestId("call-detail-trust");
    expect(line).toHaveTextContent("From untrusted web content");
    expect(line).toHaveClass("warn");
  });
  it("CallDetail shows the plain not-checked line for a tainted call while relaxed", async () => {
    call(true, true);
    fireEvent.click(screen.getByTestId("call-detail-toggle"));
    const line = await screen.findByTestId("call-detail-trust");
    expect(line).not.toHaveTextContent("untrusted");
    expect(line).toHaveTextContent("Orcie hasn't checked it");
    expect(line).not.toHaveClass("warn");
  });
  it("relaxed here means the server says relaxed is in effect for the chat; set-but-inactive, guarded or unknown is not", () => {
    const here = (v: unknown) => relaxedChatOf(v)?.effective === true;
    expect(here({ relaxed: { mode: "default", effective: true } })).toBe(true);
    expect(here({ relaxed: { mode: "on", effective: true } })).toBe(true);
    expect(here({ relaxed: { mode: "on", effective: false, inactive: true } })).toBe(false);
    expect(here({ relaxed: { mode: "off", effective: false } })).toBe(false);
    expect(here({ relaxed: { mode: "on", effective: "yes" } })).toBe(false);
    expect(here({})).toBe(false);
  });
});

// The page: App says relaxed for the open chat only when the server says relaxed is in effect there.
describe("D134 in the App", () => {
  class ES { onmessage = null; onerror = null; onopen = null; constructor(public url: string) {} close() { /* */ } }
  const room = (relaxed: unknown) => ({ id: "r1", kind: "room", title: "Lab", unread: 0, lastSeq: 1, lastMessageAt: null, memberIds: ["a1"], lastPreview: "", relaxed });
  const agent = { id: "a1", name: "Echo", kind: "container", role: "dev", providerId: "fake", model: "m", status: "idle", dmId: "dm-a1", resources: { cpus: 1, memoryMb: 2048 }, workingIn: [], profile: { role: "", description: "", instructions: "" } };
  const api = (relaxed: unknown) => ({
    session: vi.fn(async () => ({ personId: "owner", displayName: "owner", role: "owner", secondFactorPassed: true, csrfToken: "t" })),
    conversations: vi.fn(async () => [room(relaxed)]),
    messages: vi.fn(async () => [msg(1, { conversationId: "r1", tainted: true })]),
    agents: vi.fn(async () => [agent]),
    hirePlan: vi.fn(async () => undefined),
    providers: vi.fn(async () => []),
    authMethods: vi.fn(async () => ({ google: false })),
    version: vi.fn(async () => ({ version: "dev" })),
    csrfToken: () => "t",
  }) as unknown as Api;
  const open = async (relaxed: unknown) => {
    window.history.pushState({}, "", "/c/r1");
    const r = render(<App api={api(relaxed)} EventSourceImpl={ES as never} pollMs={0} versionPollMs={0} />);
    await screen.findByTestId("message");
    return r;
  };
  it("a relaxed chat shows its tainted post without the chip", async () => {
    const { unmount } = await open({ mode: "default", effective: true });
    expect(screen.getByTestId("message")).toHaveTextContent("text 1");
    expect(screen.queryByTestId("post-tainted")).toBeNull();
    unmount();
  });
  it("a chat set relaxed while relaxed mode is off for the Orcie (inactive) still shows the chip", async () => {
    const { unmount } = await open({ mode: "on", effective: false, inactive: true });
    expect(screen.getByTestId("post-tainted")).toBeInTheDocument();
    unmount();
  });
  it("a guarded chat, or a server that doesn't say, shows the chip", async () => {
    let r = await open({ mode: "off", effective: false });
    expect(screen.getByTestId("post-tainted")).toBeInTheDocument();
    r.unmount();
    r = await open(undefined);
    expect(screen.getByTestId("post-tainted")).toBeInTheDocument();
    r.unmount();
  });
});
