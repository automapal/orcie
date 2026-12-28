import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { App } from "../../src/App";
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
/** Waits until the App rendered after `before` has opened its own stream: the lists can be on screen before the stream's effect
 * has run, and an event sent then would go to the previous test's FakeES and be lost (QA, flaky under load). */
async function newStream(before: FakeES | undefined): Promise<FakeES> {
  await waitFor(() => expect(FakeES.last).not.toBe(before));
  return FakeES.last;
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
    hirePlan: vi.fn(async () => undefined),
    providers: vi.fn(async () => [{ id: "fake", label: "Echo", signedIn: true }]),
    modelsByProvider: vi.fn(async () => [{ id: "claude", name: "Claude", signedIn: true, models: ["sonnet", "opus", "haiku"], defaultModel: "sonnet" }]),
    agents: vi.fn(async () => []),
    stopAgent: vi.fn(async () => undefined),
    authMethods: vi.fn(async () => ({ google: false })),
    updateAgent: vi.fn(async () => { throw new Error("not stubbed"); }),
    csrfToken: () => "t",
    version: vi.fn(async () => ({ version: "0.0.53", build: "0d41ba1" })),
    ...over,
  } as unknown as Api;
}

describe("App", () => {
  it("shows the signed-out screen when there is no session", async () => {
    const api = fakeApi({ session: vi.fn(async () => { throw new SignedOutError(); }) });
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    expect(await screen.findByTestId("signed-out")).toBeInTheDocument();
    expect(screen.queryByTestId("conversation-list")).toBeNull();
  });
  it("loads conversations and shows the messages of the one in the address", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    render(<App api={fakeApi()} EventSourceImpl={FakeES as never} pollMs={0} />);
    expect(await screen.findByTestId("conversation-list")).toBeInTheDocument();
    expect(await screen.findByText("hello there")).toBeInTheDocument();
  });
  it("falls back with a notice for an unknown conversation in the address", async () => {
    window.history.pushState({}, "", "/c/nope");
    render(<App api={fakeApi()} EventSourceImpl={FakeES as never} pollMs={0} />);
    expect(await screen.findByTestId("unknown-conversation")).toBeInTheDocument();
  });
  it("opens a conversation when it is picked and puts it in the address", async () => {
    window.history.pushState({}, "", "/");
    const api = fakeApi();
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    fireEvent.click((await screen.findAllByTestId("conversation-item")).find((i) => i.getAttribute("data-id") === "dm-echo")!);
    await waitFor(() => expect(window.location.pathname).toBe("/c/dm-echo"));
  });
  it("sends a message through the outbox and posts it to the open conversation", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    const api = fakeApi();
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    await screen.findByText("hello there");
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "ping" } });
    fireEvent.click(screen.getByTestId("composer-send"));
    await waitFor(() => expect(api.postMessage).toHaveBeenCalled());
    expect((api.postMessage as unknown as ReturnType<typeof vi.fn>).mock.calls[0]![0]).toBe("dm-echo");
  });
  it("shows a live message from the stream", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    const esBefore = FakeES.last;
    render(<App api={fakeApi()} EventSourceImpl={FakeES as never} pollMs={0} />);
    await screen.findByText("hello there");
    const es = await newStream(esBefore);
    es.emit({ id: 1, type: "message", message: m(2, "from the agent", { senderRole: "agent", senderName: "echo", senderId: "echo" }) });
    expect(await screen.findByText("from the agent")).toBeInTheDocument();
  });
  it("signs out and freezes sending when the stream reports a revoke", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    const api = fakeApi();
    const esBefore = FakeES.last;
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    await screen.findByText("hello there");
    const es = await newStream(esBefore);
    es.emit({ id: 5, type: "session-revoked" });
    expect(await screen.findByTestId("signed-out")).toBeInTheDocument();
    expect(screen.queryByText("hello there")).toBeNull();
  });
  it("refetches after a resync", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    const api = fakeApi();
    const esBefore = FakeES.last;
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    await screen.findByText("hello there");
    const before = (api.messages as unknown as ReturnType<typeof vi.fn>).mock.calls.length;
    const es = await newStream(esBefore);
    es.emit({ id: 9, type: "resync" });
    await waitFor(() => expect((api.messages as unknown as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThan(before));
  });
  it("an agent HR just hired shows in the sidebar without a reload (event for an unknown id refetches)", async () => {
    window.history.pushState({}, "", "/");
    const base = { id: "hr", name: "HR", kind: "container", role: "hr", providerId: "fake", model: "m", status: "idle", dmId: "dm-hr", resources: { cpus: 1, memoryMb: 2048 }, workingIn: [], profile: { role: "", description: "", instructions: "" } };
    const nova = { ...base, id: "nova", name: "nova", role: "worker", dmId: "dm-nova" };
    let list: unknown[] = [base];
    const api = fakeApi({ agents: vi.fn(async () => list as never) });
    const esBefore = FakeES.last;
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    await waitFor(() => expect(screen.getByTestId("sidebar-footer")).toHaveTextContent("1 agent"));
    const es = await newStream(esBefore);
    list = [base, nova];
    es.emit({ id: 3, type: "agent", agentId: "nova", status: "idle" });
    await waitFor(() => expect(screen.getByTestId("sidebar-footer")).toHaveTextContent("2 agents"));
  });
  it("signs out when the session poll gets a 401", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    let n = 0;
    const api = fakeApi({ session: vi.fn(async () => { if (++n > 1) throw new SignedOutError(); return session; }) });
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={20} />);
    expect(await screen.findByTestId("signed-out", {}, { timeout: 15_000 })).toBeInTheDocument();
  });
  it("#1660 §6 [automapal-orcie-fe-2]: a poll that can't reach the server shows the retry banner and keeps the member signed in", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    let n = 0; let down: Error | undefined;
    const api = fakeApi({ session: vi.fn(async () => { if (++n > 1 && down) throw down; return session; }) });
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={20} />);
    await screen.findByText("hello there");
    down = new TypeError("Failed to fetch");
    expect(await screen.findByTestId("conn-problem", {}, { timeout: 15_000 })).toHaveTextContent("Can't reach the server. Retrying…");
    down = new ApiError(503, "signin_unavailable");
    await waitFor(() => expect(screen.getByTestId("conn-problem")).toHaveTextContent(/sign-in/i), { timeout: 15_000 });
    expect(screen.queryByTestId("signed-out")).toBeNull();
    down = undefined;
    await waitFor(() => expect(screen.queryByTestId("conn-problem")).toBeNull(), { timeout: 15_000 });
    expect(screen.queryByTestId("signed-out")).toBeNull();
  });
});

describe("App signed-out screen", () => {
  it("tells the owner how to get a sign-in link and offers no test login", async () => {
    window.localStorage.clear(); window.sessionStorage.clear();
    const api = fakeApi({ session: vi.fn(async () => { throw new SignedOutError(); }) });
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    const screenEl = await screen.findByTestId("signed-out");
    expect(screenEl).toHaveTextContent("orcie signin");
    expect(screen.queryByTestId("local-sign-in")).toBeNull();
    // The only button copies the command; nothing signs in from the page itself.
    expect(screen.getAllByRole("button").map((b) => b.dataset.testid)).toEqual(["signin-copy", "signin-copy-folder", "signin-copy-server"]);
    // Both forms, as Settings shows them: Homebrew's `orcie signin` first (the owner's Mac), the folder's `./orcie signin` after.
    expect(screenEl).toHaveTextContent("Run orcie signin");
    expect(screen.getByTestId("signin-alt")).toHaveTextContent("Not installed with Homebrew? In the Orcie folder, run ./orcie signin");
    expect(screenEl).toHaveTextContent("Sign in to Orcie");
  });
  it("says the sign-in ended for a browser that was signed in before, and 'You signed out' after Sign out", async () => {
    const { SignedOut, noteSignedIn, noteSignedOutByHand } = await import("../../src/SignedOut");
    const api = fakeApi({});
    noteSignedIn();
    const { unmount } = render(<SignedOut api={api} />);
    expect(screen.getByTestId("signed-out")).toHaveTextContent("Your sign-in has ended");
    expect(screen.getByTestId("signed-out")).toHaveTextContent("still here");
    unmount();
    noteSignedOutByHand();
    render(<SignedOut api={api} />);
    expect(screen.getByTestId("signed-out")).toHaveTextContent("You signed out");
    window.localStorage.clear(); window.sessionStorage.clear();
  });
});

describe("App unread badges", () => {
  const withUnread = [
    { id: "dm-echo", kind: "owner-dm", title: "echo", unread: 3, lastSeq: 1, lastMessageAt: null },
    { id: "room1", kind: "room", title: "Team", unread: 2, lastSeq: 0, lastMessageAt: null },
  ];
  it("shows no unread badge on the conversation that is open", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    render(<App api={fakeApi({ conversations: vi.fn(async () => withUnread) })} EventSourceImpl={FakeES as never} pollMs={0} />);
    await screen.findByText("hello there");
    const open = screen.getAllByTestId("conversation-item").find((i) => i.getAttribute("aria-current") === "page")!;
    expect(open.querySelector(".badge")).toBeNull();
    const other = screen.getAllByTestId("conversation-item").find((i) => i.getAttribute("data-id") === "room1")!;
    expect(other.querySelector(".badge")).toHaveTextContent("2");
  });
  it("keeps the open conversation at zero when a live unread count arrives for it", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    const esBefore = FakeES.last;
    render(<App api={fakeApi({ conversations: vi.fn(async () => withUnread) })} EventSourceImpl={FakeES as never} pollMs={0} />);
    await screen.findByText("hello there");
    const es = await newStream(esBefore);
    es.emit({ id: 1, type: "conversation", conversationId: "dm-echo", unread: 4 });
    const open = screen.getAllByTestId("conversation-item").find((i) => i.getAttribute("aria-current") === "page")!;
    expect(open.querySelector(".badge")).toBeNull();
  });
  it("does not count the open conversation in the unread total", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    render(<App api={fakeApi({ conversations: vi.fn(async () => withUnread) })} EventSourceImpl={FakeES as never} pollMs={0} />);
    await screen.findByText("hello there");
    expect(screen.getByTestId("unread-total")).toHaveTextContent("2");
  });
  it("reads conversations again when the stream first opens, so a reply in the load gap shows up", async () => {
    window.history.pushState({}, "", "/");
    let reads = 0;
    const conversations = vi.fn(async () => (++reads === 1 ? convs : withUnread));
    const esBefore = FakeES.last;
    render(<App api={fakeApi({ conversations })} EventSourceImpl={FakeES as never} pollMs={0} />);
    await screen.findByTestId("conversation-list");
    const row = () => screen.getAllByTestId("conversation-item").find((i) => i.getAttribute("data-id") === "dm-echo")!;
    expect(row()).not.toHaveAttribute("data-unread");
    const es = await newStream(esBefore);
    (es as unknown as { onopen?: () => void }).onopen?.();
    await waitFor(() => expect(row()).toHaveAttribute("data-unread", "true"));
    expect(row().querySelector(".badge")).toHaveTextContent("3");
  });
});

describe("App create room", () => {
  const agentView = { id: "ann", name: "Ann", kind: "container", providerId: "fake", model: "m", status: "idle", dmId: "dm-ann" };
  it("creates a room with the chosen agents, then opens it", async () => {
    window.history.pushState({}, "", "/");
    const list = [...convs];
    const api = fakeApi({
      conversations: vi.fn(async () => list),
      agents: vi.fn(async () => [agentView]),
      createRoom: vi.fn(async () => { const c = { id: "room-new", kind: "room", title: "Crew", unread: 0, lastSeq: 0, lastMessageAt: null }; list.push(c); return c; }),
    });
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    fireEvent.click(await screen.findByTestId("new-room"));
    fireEvent.click(await screen.findByLabelText("Ann"));
    fireEvent.change(screen.getByTestId("room-title"), { target: { value: "Crew" } });
    fireEvent.click(screen.getByTestId("room-create"));
    await waitFor(() => expect(window.location.pathname).toBe("/c/room-new"));
    expect((api.createRoom as unknown as ReturnType<typeof vi.fn>).mock.calls[0]![0]).toEqual({ title: "Crew", agentIds: ["ann"] });
  });
  it("closes the form when a conversation is picked", async () => {
    window.history.pushState({}, "", "/");
    render(<App api={fakeApi()} EventSourceImpl={FakeES as never} pollMs={0} />);
    fireEvent.click(await screen.findByTestId("new-room"));
    expect(await screen.findByTestId("room-title")).toBeInTheDocument();
    fireEvent.click(screen.getAllByTestId("conversation-item")[0]!);
    await waitFor(() => expect(screen.queryByTestId("room-title")).toBeNull());
  });
});

describe("App agent details", () => {
  const hr = { id: "hr", name: "HR", kind: "container", role: "hr", providerId: "fake", model: "m", status: "idle", dmId: "dm-hr", resources: { cpus: 1, memoryMb: 2048 } };
  const bob = { id: "bob", name: "Bob", kind: "container", role: "worker", providerId: "fake", model: "m", status: "working", dmId: "dm-bob", resources: { cpus: 2, memoryMb: 4096 } };
  const list = [
    { id: "dm-bob", kind: "owner-dm", title: "Bob", unread: 0, lastSeq: 0, lastMessageAt: null },
    { id: "dm-hr", kind: "owner-dm", title: "HR", unread: 0, lastSeq: 0, lastMessageAt: null },
  ];
  it("pins the HR direct message at the top of the sidebar", async () => {
    window.history.pushState({}, "", "/");
    render(<App api={fakeApi({ conversations: vi.fn(async () => list), agents: vi.fn(async () => [bob, hr]) })} EventSourceImpl={FakeES as never} pollMs={0} />);
    await screen.findByTestId("conversation-list");
    await waitFor(() => expect(screen.getAllByTestId("conversation-item")[0]).toHaveAttribute("data-id", "dm-hr"));
  });
  it("shows the agent's cpu and memory in its direct message", async () => {
    window.history.pushState({}, "", "/c/dm-bob");
    render(<App api={fakeApi({ conversations: vi.fn(async () => list), agents: vi.fn(async () => [bob, hr]), messages: vi.fn(async () => []) })} EventSourceImpl={FakeES as never} pollMs={0} />);
    expect(await screen.findByTestId("agent-resources")).toHaveTextContent("2 CPUs, 4 GB memory");
  });
  it("shows nothing about resources in a room or when the server sends none", async () => {
    window.history.pushState({}, "", "/c/dm-hr");
    const noRes = { ...hr, resources: undefined };
    render(<App api={fakeApi({ conversations: vi.fn(async () => list), agents: vi.fn(async () => [noRes]), messages: vi.fn(async () => []) })} EventSourceImpl={FakeES as never} pollMs={0} />);
    await screen.findByTestId("conversation-list");
    expect(screen.queryByTestId("agent-resources")).toBeNull();
  });
  it("still works when the agent list cannot be loaded", async () => {
    window.history.pushState({}, "", "/c/dm-bob");
    const { ApiError } = await import("../../src/api");
    render(<App api={fakeApi({ conversations: vi.fn(async () => list), agents: vi.fn(async () => { throw new ApiError(500); }), messages: vi.fn(async () => []) })} EventSourceImpl={FakeES as never} pollMs={0} />);
    expect(await screen.findByTestId("conversation-list")).toBeInTheDocument();
  });
});

describe("App threads", () => {
  const parent = m(1, "parent text", { replyCount: 1, lastReplyAt: "2026-12-03T10:05:00Z" });
  const reply = m(2, "reply text", { parentSeq: 1, senderName: "echo", senderId: "echo", senderRole: "agent" });
  function threadApi(over: Partial<Record<keyof Api, unknown>> = {}) {
    return fakeApi({
      messages: vi.fn(async () => [parent, reply]),
      thread: vi.fn(async () => ({ parent, replies: [reply] })),
      ...over,
    });
  }
  it("opens the thread panel from a message's replies link and keeps replies out of the main list", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    const api = threadApi();
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    await screen.findByText("parent text");
    expect(screen.queryByText("reply text")).toBeNull();
    fireEvent.click(screen.getByTestId("open-thread"));
    expect(await screen.findByTestId("thread-panel")).toBeInTheDocument();
    expect(await screen.findByText("reply text")).toBeInTheDocument();
    expect((api.thread as unknown as ReturnType<typeof vi.fn>).mock.calls[0]).toEqual(["dm-echo", 1]);
  });
  it("posts a reply with the parent's number", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    const api = threadApi();
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    await screen.findByText("parent text");
    fireEvent.click(screen.getByTestId("open-thread"));
    await screen.findByTestId("thread-panel");
    fireEvent.change(screen.getByTestId("thread-composer-input"), { target: { value: "my reply" } });
    fireEvent.click(screen.getByTestId("thread-composer-send"));
    await waitFor(() => expect(api.postMessage).toHaveBeenCalled());
    const [cid, body] = (api.postMessage as unknown as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(cid).toBe("dm-echo");
    expect(body).toMatchObject({ text: "my reply", parentSeq: 1 });
  });
  // Room chat a11y [automapal-orcie-fe]: the thread panel takes focus when it opens and gives it back when it closes.
  it("focuses the thread's heading on open and returns focus to the opener on Close and on Esc", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    render(<App api={threadApi()} EventSourceImpl={FakeES as never} pollMs={0} />);
    await screen.findByText("parent text");
    const opener = screen.getByTestId("open-thread");
    opener.focus();
    fireEvent.click(opener);
    await waitFor(() => expect(screen.getByTestId("thread-heading")).toHaveFocus());
    fireEvent.click(screen.getByTestId("thread-close"));
    await waitFor(() => expect(screen.queryByTestId("thread-panel")).toBeNull());
    expect(opener).toHaveFocus();
    opener.focus();
    fireEvent.click(opener);
    await waitFor(() => expect(screen.getByTestId("thread-heading")).toHaveFocus());
    fireEvent.keyDown(screen.getByTestId("thread-composer-input"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("thread-panel")).toBeNull());
    expect(opener).toHaveFocus();
  });
  // #344 [automapal-orcie-fe-2]: at 900px and below the panel is drawn over the chat (styles.css), so the chat is inert while
  // it is open: Tab can't reach the controls hidden under it. Wider, the two sit side by side and the chat stays live.
  it("makes the covered chat inert while the thread is open at 900px and below", async () => {
    const narrow = vi.fn((q: string) => ({ matches: q === "(max-width: 900px)", media: q, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    vi.stubGlobal("matchMedia", narrow);
    try {
      window.history.pushState({}, "", "/c/dm-echo");
      const { container } = render(<App api={threadApi()} EventSourceImpl={FakeES as never} pollMs={0} />);
      await screen.findByText("parent text");
      const chat = container.querySelector("main.chat")!;
      expect(chat.hasAttribute("inert")).toBe(false);
      fireEvent.click(screen.getByTestId("open-thread"));
      await waitFor(() => expect(screen.getByTestId("thread-heading")).toHaveFocus());
      expect(chat.hasAttribute("inert")).toBe(true);
      fireEvent.click(screen.getByTestId("thread-close"));
      await waitFor(() => expect(screen.queryByTestId("thread-panel")).toBeNull());
      expect(chat.hasAttribute("inert")).toBe(false);
      expect(screen.getByTestId("open-thread")).toHaveFocus();
    } finally { vi.unstubAllGlobals(); }
  });
  it("leaves the chat live beside an open thread on a wide screen", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    const { container } = render(<App api={threadApi()} EventSourceImpl={FakeES as never} pollMs={0} />);
    await screen.findByText("parent text");
    fireEvent.click(screen.getByTestId("open-thread"));
    await waitFor(() => expect(screen.getByTestId("thread-heading")).toHaveFocus());
    expect(container.querySelector("main.chat")!.hasAttribute("inert")).toBe(false);
  });
  it("shows a live reply in the open thread and bumps the parent's count", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    const esBefore = FakeES.last;
    render(<App api={threadApi()} EventSourceImpl={FakeES as never} pollMs={0} />);
    await screen.findByText("parent text");
    fireEvent.click(screen.getByTestId("open-thread"));
    await screen.findByTestId("thread-panel");
    const es = await newStream(esBefore);
    es.emit({ id: 9, type: "message", message: m(3, "live reply", { parentSeq: 1, senderId: "echo", senderName: "echo", senderRole: "agent" }), thread: { parentSeq: 1, replyCount: 2, lastReplyAt: "2026-12-03T10:06:00Z" } });
    expect(await screen.findByText("live reply")).toBeInTheDocument();
    expect(screen.getByTestId("open-thread")).toHaveTextContent("2 replies");
  });
  it("keeps the panel open with an error notice when the thread cannot be refreshed", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    const { ApiError } = await import("../../src/api");
    render(<App api={threadApi({ thread: vi.fn(async () => { throw new ApiError(500); }) })} EventSourceImpl={FakeES as never} pollMs={0} />);
    await screen.findByText("parent text");
    fireEvent.click(screen.getByTestId("open-thread"));
    expect(await screen.findByTestId("thread-panel")).toBeInTheDocument();
    expect(await screen.findByTestId("thread-error")).toBeInTheDocument();
    expect(screen.getByTestId("thread-composer-input")).toBeInTheDocument();
  });
  it("highlights the message named in the address", async () => {
    window.history.pushState({}, "", "/c/dm-echo/m/1");
    render(<App api={threadApi()} EventSourceImpl={FakeES as never} pollMs={0} />);
    const el = await screen.findByText("parent text");
    expect(el.closest("[data-testid=message]")).toHaveAttribute("data-highlighted", "true");
  });
  it("closes the thread panel when another conversation opens", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    render(<App api={threadApi()} EventSourceImpl={FakeES as never} pollMs={0} />);
    await screen.findByText("parent text");
    fireEvent.click(screen.getByTestId("open-thread"));
    await screen.findByTestId("thread-panel");
    fireEvent.click(screen.getAllByTestId("conversation-item").find((i) => i.getAttribute("data-id") === "room1")!);
    await waitFor(() => expect(screen.queryByTestId("thread-panel")).toBeNull());
  });
});

describe("App typing indicators", () => {
  const echo = { id: "echo", name: "echo", kind: "container", providerId: "fake", model: "m", status: "idle", dmId: "dm-echo" };
  it("shows who is typing in the open conversation and hides it on off", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    const esBefore = FakeES.last;
    render(<App api={fakeApi({ agents: vi.fn(async () => [echo]) })} EventSourceImpl={FakeES as never} pollMs={0} />);
    await screen.findByText("hello there");
    const es = await newStream(esBefore);
    es.emit({ id: 1, type: "typing", conversationId: "dm-echo", agentId: "echo", on: true });
    expect(await screen.findByTestId("activity-row")).toHaveTextContent("echo");
    expect(screen.getByTestId("activity-row")).toHaveTextContent("is thinking");
    es.emit({ id: 2, type: "typing", conversationId: "dm-echo", agentId: "echo", on: false });
    await waitFor(() => expect(screen.queryByTestId("activity-row")).toBeNull());
  });
  it("does not show typing from another conversation", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    const esBefore = FakeES.last;
    render(<App api={fakeApi()} EventSourceImpl={FakeES as never} pollMs={0} />);
    await screen.findByText("hello there");
    const es = await newStream(esBefore);
    es.emit({ id: 1, type: "typing", conversationId: "room1", agentId: "echo", on: true });
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByTestId("activity-row")).toBeNull();
  });
  it("hides the indicator when the agent's message arrives", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    const esBefore = FakeES.last;
    render(<App api={fakeApi()} EventSourceImpl={FakeES as never} pollMs={0} />);
    await screen.findByText("hello there");
    const es = await newStream(esBefore);
    es.emit({ id: 1, type: "typing", conversationId: "dm-echo", agentId: "echo", on: true });
    await screen.findByTestId("activity-row");
    es.emit({ id: 2, type: "message", message: m(2, "done", { senderId: "echo", senderName: "echo", senderRole: "agent" }) });
    await waitFor(() => expect(screen.queryByTestId("activity-row")).toBeNull());
  });
  it("drops a stale indicator after the timeout even without an off event", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    const esBefore = FakeES.last;
    render(<App api={fakeApi()} EventSourceImpl={FakeES as never} pollMs={0} typingTimeoutMs={50} />);
    await screen.findByText("hello there");
    const es = await newStream(esBefore);
    es.emit({ id: 1, type: "typing", conversationId: "dm-echo", agentId: "echo", on: true });
    await screen.findByTestId("activity-row");
    await waitFor(() => expect(screen.queryByTestId("activity-row")).toBeNull(), { timeout: 15_000 });
  });
});

describe("App read state", () => {
  it("tells the server the open conversation is read when a new message arrives in it", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    const api = fakeApi();
    const esBefore = FakeES.last;
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} readDelayMs={10} />);
    await screen.findByText("hello there");
    const calls = () => (api.messages as unknown as ReturnType<typeof vi.fn>).mock.calls.length;
    const before = calls();
    const es = await newStream(esBefore);
    es.emit({ id: 1, type: "message", message: m(2, "new one", { senderId: "echo", senderName: "echo", senderRole: "agent" }) });
    await waitFor(() => expect(calls()).toBeGreaterThan(before));
    const last = (api.messages as unknown as ReturnType<typeof vi.fn>).mock.calls.at(-1)!;
    expect(last[0]).toBe("dm-echo");
  });
});

describe("App unread after leaving", () => {
  it("shows no badge on a conversation the owner read, after moving to another", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    const esBefore = FakeES.last;
    render(<App api={fakeApi()} EventSourceImpl={FakeES as never} pollMs={0} readDelayMs={10} />);
    await screen.findByText("hello there");
    const es = await newStream(esBefore);
    es.emit({ id: 1, type: "message", message: m(2, "new one", { senderId: "echo", senderName: "echo", senderRole: "agent" }) });
    es.emit({ id: 2, type: "conversation", conversationId: "dm-echo", unread: 1 });
    await screen.findByText("new one");
    await new Promise((r) => setTimeout(r, 60));
    fireEvent.click(screen.getAllByTestId("conversation-item").find((i) => i.getAttribute("data-id") === "room1")!);
    await waitFor(() => expect(window.location.pathname).toBe("/c/room1"));
    const echoRow = screen.getAllByTestId("conversation-item").find((i) => i.getAttribute("data-id") === "dm-echo")!;
    expect(echoRow.querySelector(".badge")).toBeNull();
  });
});

describe("App message list extras", () => {
  it("marks where the unread messages start when a conversation opens", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    const list = [{ id: "dm-echo", kind: "owner-dm", title: "echo", unread: 1, lastSeq: 2, lastMessageAt: null }];
    render(<App api={fakeApi({ conversations: vi.fn(async () => list), messages: vi.fn(async () => [m(1, "old one", { senderId: "echo", senderName: "echo", senderRole: "agent" }), m(2, "unread one", { senderId: "echo", senderName: "echo", senderRole: "agent" })]) })} EventSourceImpl={FakeES as never} pollMs={0} />);
    await screen.findByText("unread one");
    const divider = screen.getByTestId("new-divider");
    expect(divider.nextElementSibling).toHaveAttribute("data-seq", "2");
  });
  it("shows an empty state in a new DM", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    render(<App api={fakeApi({ messages: vi.fn(async () => []) })} EventSourceImpl={FakeES as never} pollMs={0} />);
    await waitFor(() => expect(screen.getByTestId("message-list")).toHaveTextContent("direct message with echo"));
  });
});

describe("App New divider placement", () => {
  it("skips the owner's own messages and ignores messages that arrive after opening", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    const list = [{ id: "dm-echo", kind: "owner-dm", title: "echo", unread: 1, lastSeq: 3, lastMessageAt: null }];
    const msgs = [m(1, "read before", { senderId: "echo", senderName: "echo", senderRole: "agent" }), m(2, "unread reply", { senderId: "echo", senderName: "echo", senderRole: "agent" }), m(3, "owner after")];
    const esBefore = FakeES.last;
    render(<App api={fakeApi({ conversations: vi.fn(async () => list), messages: vi.fn(async () => msgs) })} EventSourceImpl={FakeES as never} pollMs={0} />);
    await screen.findByText("owner after");
    expect(screen.getByTestId("new-divider").nextElementSibling).toHaveAttribute("data-seq", "2");
    const es = await newStream(esBefore);
    es.emit({ id: 1, type: "message", message: m(4, "later one", { senderId: "echo", senderName: "echo", senderRole: "agent" }) });
    await screen.findByText("later one");
    expect(screen.getByTestId("new-divider").nextElementSibling).toHaveAttribute("data-seq", "2");
  });
  it("still marks the conversation read on the server when leaving right after a message lands", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    const api = fakeApi();
    const esBefore = FakeES.last;
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} readDelayMs={5000} />);
    await screen.findByText("hello there");
    const calls = () => (api.messages as unknown as ReturnType<typeof vi.fn>).mock.calls;
    const es = await newStream(esBefore);
    es.emit({ id: 1, type: "message", message: m(2, "just landed", { senderId: "echo", senderName: "echo", senderRole: "agent" }) });
    await screen.findByText("just landed");
    const before = calls().length;
    fireEvent.click(screen.getAllByTestId("conversation-item").find((i) => i.getAttribute("data-id") === "room1")!);
    await waitFor(() => expect(calls().slice(before).some((c) => c[0] === "dm-echo")).toBe(true));
  });
});

describe("App mentions", () => {
  it("offers the room's member agents when typing @", async () => {
    window.history.pushState({}, "", "/c/room1");
    const list = [{ id: "room1", kind: "room", title: "Team", unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: ["ada"] }];
    const agents = [
      { id: "ada", name: "ada", kind: "container", role: "worker", providerId: "fake", model: "m", status: "idle", dmId: "dm-ada", resources: { cpus: 1, memoryMb: 2048 } },
      { id: "bo", name: "bo", kind: "container", role: "worker", providerId: "fake", model: "m", status: "idle", dmId: "dm-bo", resources: { cpus: 1, memoryMb: 2048 } },
    ];
    render(<App api={fakeApi({ conversations: vi.fn(async () => list), agents: vi.fn(async () => agents), messages: vi.fn(async () => []) })} EventSourceImpl={FakeES as never} pollMs={0} />);
    const box = (await screen.findByTestId("composer-input")) as HTMLTextAreaElement;
    await waitFor(() => expect(screen.getByTestId("conversation-list")).toBeInTheDocument());
    await new Promise((r) => setTimeout(r, 20));
    fireEvent.change(box, { target: { value: "@" } });
    box.setSelectionRange(1, 1);
    fireEvent.select(box);
    expect((await screen.findAllByTestId("mention-option")).map((o) => o.querySelector(".mention-name")?.textContent)).toEqual(["ada"]);
  });
});

describe("App F4: live activity, Stop, reconnect", () => {
  const echo = { id: "echo", name: "echo", kind: "container", role: "worker", providerId: "fake", model: "m", status: "idle", dmId: "dm-echo", resources: { cpus: 1, memoryMb: 2048 } };
  it("shows the live activity row while the agent works, and clears it when the turn ends", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    const esBefore = FakeES.last;
    render(<App api={fakeApi({ agents: vi.fn(async () => [echo]) })} EventSourceImpl={FakeES as never} pollMs={0} />);
    await screen.findByText("hello there");
    const es = await newStream(esBefore);
    es.emit({ id: 1, type: "typing", conversationId: "dm-echo", agentId: "echo", on: true });
    es.emit({ id: 2, type: "activity", conversationId: "dm-echo", agentId: "echo", item: { id: "c1", tool: "web_search", summary: "grinders", startedAt: "x" } });
    expect(await screen.findByTestId("activity-row")).toHaveTextContent("Web search");
    expect(screen.getByTestId("conversation-status")).toHaveTextContent("Working…");
    es.emit({ id: 3, type: "typing", conversationId: "dm-echo", agentId: "echo", on: false });
    await waitFor(() => expect(screen.queryByTestId("activity-row")).toBeNull());
  });
  it("Stop calls the stop route for the working agent", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    const stopAgent = vi.fn(async () => undefined);
    const esBefore = FakeES.last;
    render(<App api={fakeApi({ agents: vi.fn(async () => [echo]), stopAgent })} EventSourceImpl={FakeES as never} pollMs={0} />);
    await screen.findByText("hello there");
    await waitFor(() => expect(screen.getByTestId("conversation-status")).toHaveTextContent("Idle"));
    const es = await newStream(esBefore);
    es.emit({ id: 1, type: "typing", conversationId: "dm-echo", agentId: "echo", on: true });
    fireEvent.click(await screen.findByTestId("stop"));
    await waitFor(() => expect(stopAgent).toHaveBeenCalledWith("echo"));
  });
  it("updates status dots from agent events", async () => {
    window.history.pushState({}, "", "/");
    const esBefore = FakeES.last;
    render(<App api={fakeApi({ agents: vi.fn(async () => [echo]) })} EventSourceImpl={FakeES as never} pollMs={0} />);
    await screen.findByTestId("conversation-list");
    await waitFor(() => expect(screen.getByTestId("sidebar-footer")).toHaveTextContent("1 agent"));
    const es = await newStream(esBefore);
    es.emit({ id: 1, type: "agent", agentId: "echo", status: "queued" });
    const row = await waitFor(() => screen.getAllByTestId("conversation-item").find((i) => i.getAttribute("data-id") === "dm-echo")!);
    await waitFor(() => expect(row.querySelector("[data-testid=status-dot]")).toHaveAttribute("data-status", "queued"));
  });
  it("refetches agents and drops stale live state when the stream reconnects", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    const agents = vi.fn(async () => [echo]);
    const esBefore = FakeES.last;
    render(<App api={fakeApi({ agents })} EventSourceImpl={FakeES as never} pollMs={0} />);
    await screen.findByText("hello there");
    const es = await newStream(esBefore);
    es.emit({ id: 1, type: "typing", conversationId: "dm-echo", agentId: "echo", on: true });
    await screen.findByTestId("stop");
    const before = agents.mock.calls.length;
    (FakeES.last as unknown as { onerror: () => void }).onerror();
    (FakeES.last as unknown as { onopen: () => void }).onopen();
    await waitFor(() => expect(agents.mock.calls.length).toBeGreaterThan(before));
    await waitFor(() => expect(screen.queryByTestId("stop")).toBeNull());
  });
});

describe("App: working state from status after a reload (no typing replayed)", () => {
  const bo = { id: "bo", name: "bo", kind: "container", role: "worker", providerId: "fake", model: "m", status: "working", dmId: "dm-echo", resources: { cpus: 1, memoryMb: 2048 } };
  it("a DM whose agent is working shows Working…, Stop and the live row without any typing event", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    const stopAgent = vi.fn(async () => undefined);
    const esBefore = FakeES.last;
    render(<App api={fakeApi({ agents: vi.fn(async () => [bo]), stopAgent })} EventSourceImpl={FakeES as never} pollMs={0} />);
    await screen.findByText("hello there");
    await waitFor(() => expect(screen.getByTestId("conversation-status")).toHaveTextContent("Working…"));
    expect(screen.getByTestId("activity-row")).toHaveTextContent("is thinking");
    const row = screen.getAllByTestId("conversation-item").find((i) => i.getAttribute("data-id") === "dm-echo")!;
    expect(row).toHaveAttribute("data-working", "true");
    fireEvent.click(screen.getByTestId("stop"));
    await waitFor(() => expect(stopAgent).toHaveBeenCalledWith("bo"));
    const es = await newStream(esBefore);
    es.emit({ id: 1, type: "agent", agentId: "bo", status: "idle" });
    await waitFor(() => expect(screen.getByTestId("conversation-status")).toHaveTextContent("Idle"));
    expect(screen.queryByTestId("stop")).toBeNull();
  });
  it("a room uses workingIn to show who is working, and says how many members otherwise", async () => {
    window.history.pushState({}, "", "/c/room1");
    const list = [{ id: "room1", kind: "room", title: "Team", unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: ["ada", "bo"] }];
    const ada = { ...bo, id: "ada", name: "ada", dmId: "dm-ada", workingIn: "room1" };
    const idleBo = { ...bo, status: "idle", dmId: "dm-bo" };
    const stopAgent = vi.fn(async () => undefined);
    const esBefore = FakeES.last;
    render(<App api={fakeApi({ conversations: vi.fn(async () => list), agents: vi.fn(async () => [ada, idleBo]), messages: vi.fn(async () => []), stopAgent })} EventSourceImpl={FakeES as never} pollMs={0} />);
    await waitFor(() => expect(screen.getByTestId("conversation-status")).toHaveTextContent("ada working"));
    fireEvent.click(screen.getByTestId("stop"));
    await waitFor(() => expect(stopAgent).toHaveBeenCalledWith("ada"));
    expect(stopAgent).not.toHaveBeenCalledWith("bo");
    const es = await newStream(esBefore);
    es.emit({ id: 1, type: "agent", agentId: "ada", status: "idle" });
    await waitFor(() => expect(screen.getByTestId("conversation-status")).toHaveTextContent("2 members"));
  });
});

describe("App: Stop per agent in the activity row (#208)", () => {
  const bo = { id: "bo", name: "bo", kind: "container", role: "worker", providerId: "fake", model: "m", status: "working", dmId: "dm-bo", resources: { cpus: 1, memoryMb: 2048 }, workingIn: "room1" };
  it("in a room with two working agents, one agent's Stop stops only that agent", async () => {
    window.history.pushState({}, "", "/c/room1");
    const list = [{ id: "room1", kind: "room", title: "Team", unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: ["ada", "bo"] }];
    const ada = { ...bo, id: "ada", name: "ada", dmId: "dm-ada" };
    const stopAgent = vi.fn(async () => undefined);
    render(<App api={fakeApi({ conversations: vi.fn(async () => list), agents: vi.fn(async () => [ada, bo]), messages: vi.fn(async () => []), stopAgent })} EventSourceImpl={FakeES as never} pollMs={0} />);
    await waitFor(() => expect(screen.getAllByTestId("activity-stop")).toHaveLength(2));
    const boStop = screen.getByRole("button", { name: "Stop bo" });
    fireEvent.click(boStop);
    await waitFor(() => expect(stopAgent).toHaveBeenCalledWith("bo"));
    expect(stopAgent).toHaveBeenCalledTimes(1);
    expect(boStop).toHaveTextContent("Stopping…");
    expect(screen.getByRole("button", { name: "Stop ada" })).toHaveTextContent(/^Stop$/);
  });
});

describe("App: agent profiles and live workingIn", () => {
  const ada = { id: "ada", name: "ada", kind: "container", role: "worker", providerId: "fake", model: "m", status: "idle", dmId: "dm-echo", resources: { cpus: 1, memoryMb: 2048 }, workingIn: [], profile: { role: "Writer", description: "", instructions: "" } };
  it("shows the role in the DM header, edits the profile with PATCH and shows the new role", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    const updateAgent = vi.fn(async () => ({ ...ada, profile: { ...ada.profile, role: "Editor" } }));
    render(<App api={fakeApi({ agents: vi.fn(async () => [ada]), updateAgent })} EventSourceImpl={FakeES as never} pollMs={0} />);
    expect(await screen.findByTestId("agent-role")).toHaveTextContent("Writer");
    fireEvent.click(screen.getByTestId("edit-profile"));
    fireEvent.change(await screen.findByTestId("profile-role"), { target: { value: "Editor" } });
    fireEvent.click(screen.getByTestId("profile-save"));
    await waitFor(() => expect(updateAgent).toHaveBeenCalledWith("ada", { profile: { role: "Editor" } }));
    expect(await screen.findByTestId("agent-role")).toHaveTextContent("Editor");
  });
  it("when the browser is held (409 browser_unavailable), Web still saves and a note says why", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    const updateAgent = vi.fn(async (_id: string, c: { browser?: boolean }) => {
      if (c.browser !== undefined) throw new ApiError(409, "browser_unavailable");
      return { ...ada, web: true };
    });
    render(<App api={fakeApi({ agents: vi.fn(async () => [ada]), updateAgent: updateAgent as never })} EventSourceImpl={FakeES as never} pollMs={0} />);
    fireEvent.click(await screen.findByTestId("edit-profile"));
    fireEvent.click(await screen.findByTestId("profile-web"));
    fireEvent.click(screen.getByTestId("web-confirm"));
    fireEvent.click(screen.getByTestId("profile-browser"));
    fireEvent.click(screen.getByTestId("profile-save"));
    await waitFor(() => expect(updateAgent).toHaveBeenLastCalledWith("ada", { web: true }));
    expect(updateAgent).toHaveBeenCalledWith("ada", { web: true, browser: true });
    expect(await screen.findByTestId("flash")).toHaveTextContent("Saved without the browser");
    expect(screen.queryByTestId("profile-form")).toBeNull();
  });
  it("HR's Profile has the Browser switch too (D62), and turning it off saves browser: false", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    const hrAgent = { ...ada, id: "hr", name: "HR", role: "hr", web: true, browser: true };
    const updateAgent = vi.fn(async () => ({ ...hrAgent, browser: false }));
    render(<App api={fakeApi({ agents: vi.fn(async () => [hrAgent]), updateAgent })} EventSourceImpl={FakeES as never} pollMs={0} />);
    fireEvent.click(await screen.findByTestId("edit-profile"));
    const sw = await screen.findByTestId("profile-browser");
    expect(sw).toBeChecked();
    fireEvent.click(sw);
    fireEvent.click(screen.getByTestId("profile-save"));
    await waitFor(() => expect(updateAgent).toHaveBeenCalledWith("hr", { browser: false }));
  });
  it("follows workingIn on agent events in a room: working, then moved elsewhere", async () => {
    window.history.pushState({}, "", "/c/room1");
    const list = [{ id: "room1", kind: "room", title: "Team", unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: ["ada"] }];
    const esBefore = FakeES.last;
    render(<App api={fakeApi({ conversations: vi.fn(async () => list), agents: vi.fn(async () => [ada]), messages: vi.fn(async () => []) })} EventSourceImpl={FakeES as never} pollMs={0} />);
    await waitFor(() => expect(screen.getByTestId("conversation-status")).toHaveTextContent("1 member"));
    const es = await newStream(esBefore);
    es.emit({ id: 1, type: "agent", agentId: "ada", status: "working", workingIn: ["room1"] });
    await waitFor(() => expect(screen.getByTestId("conversation-status")).toHaveTextContent("ada working"));
    expect(screen.getByTestId("stop")).toBeInTheDocument();
    es.emit({ id: 2, type: "agent", agentId: "ada", status: "working", workingIn: ["dm-echo"] });
    await waitFor(() => expect(screen.getByTestId("conversation-status")).toHaveTextContent("1 member"));
  });
});

describe("App: room member list", () => {
  it("lists members with their role and opens a member's profile editor", async () => {
    window.history.pushState({}, "", "/c/room1");
    const list = [{ id: "room1", kind: "room", title: "Team", unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: ["ada"] }];
    const ada = { id: "ada", name: "ada", kind: "container", role: "worker", providerId: "fake", model: "m", status: "idle", dmId: "dm-ada", resources: { cpus: 1, memoryMb: 2048 }, workingIn: [], profile: { role: "Writer", description: "", instructions: "" } };
    const updateAgent = vi.fn(async () => ({ ...ada, profile: { ...ada.profile, role: "Editor" } }));
    render(<App api={fakeApi({ conversations: vi.fn(async () => list), agents: vi.fn(async () => [ada]), messages: vi.fn(async () => []), updateAgent })} EventSourceImpl={FakeES as never} pollMs={0} />);
    fireEvent.click(await screen.findByTestId("member-stack"));
    const row = await screen.findByTestId("member-row");
    expect(row).toHaveTextContent("ada");
    expect(row).toHaveTextContent("Writer");
    fireEvent.click(screen.getByTestId("member-profile"));
    fireEvent.change(await screen.findByTestId("profile-role"), { target: { value: "Editor" } });
    fireEvent.click(screen.getByTestId("profile-save"));
    await waitFor(() => expect(updateAgent).toHaveBeenCalledWith("ada", { profile: { role: "Editor" } }));
    expect(await screen.findByTestId("member-stack")).toBeInTheDocument();
  });
});

describe("App: Hire goes through HR", () => {
  const hr = { id: "hr", name: "HR", kind: "container", role: "hr", providerId: "fake", model: "m", status: "idle", dmId: "dm-echo", resources: { cpus: 1, memoryMb: 2048 }, workingIn: [], profile: { role: "", description: "", instructions: "" } };
  it("shows no Hire button without an HR agent", async () => {
    window.history.pushState({}, "", "/");
    render(<App api={fakeApi()} EventSourceImpl={FakeES as never} pollMs={0} />);
    await screen.findByTestId("conversation-list");
    expect(screen.queryByTestId("new-agent")).toBeNull();
    expect(screen.getByTestId("new-room")).toBeInTheDocument();
  });
  it("Hire opens the onboarding window: HR's chat beside the agent plan, which is sent to HR as a message; no form creates agents", async () => {
    window.history.pushState({}, "", "/");
    const api = fakeApi({ agents: vi.fn(async () => [hr]) });
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    await screen.findByTestId("conversation-list");
    await waitFor(() => expect(screen.getByTestId("sidebar-footer")).toHaveTextContent("1 agent"));
    fireEvent.click(screen.getByTestId("new-agent"));
    expect(await screen.findByTestId("hire-plan")).toBeInTheDocument();
    expect(window.location.pathname).toBe("/c/dm-echo"); // HR's chat is open beside the plan
    expect(screen.getByTestId("composer-input")).toBeInTheDocument();
    expect(screen.queryByTestId("hire-skip")).toBeNull(); // the chat is right there
    fireEvent.change(screen.getByTestId("hire-name"), { target: { value: "Ada" } });
    fireEvent.change(screen.getByTestId("hire-role"), { target: { value: "Writer" } });
    expect(screen.getByTestId("hire-preview")).toHaveTextContent("Please hire an agent named Ada.");
    fireEvent.click(screen.getByTestId("hire-submit"));
    await waitFor(() => expect(api.postMessage).toHaveBeenCalled());
    const [cid, body] = (api.postMessage as unknown as ReturnType<typeof vi.fn>).mock.calls[0]!;
    expect(cid).toBe("dm-echo");
    expect(JSON.stringify(body)).toContain("Please hire an agent named Ada.");
    await waitFor(() => expect(screen.queryByTestId("hire-plan")).toBeNull());
    expect(screen.queryByTestId("agent-name")).toBeNull();
  });
});

describe("App: HR's proposed plan (propose_plan)", () => {
  const hr = { id: "hr", name: "HR", kind: "container", role: "hr", providerId: "fake", model: "m", status: "idle", dmId: "dm-echo", resources: { cpus: 1, memoryMb: 2048 }, workingIn: [], profile: { role: "", description: "", instructions: "" } };
  const T = "2026-12-06T10:42:00.000Z";
  const plan = { name: "Ada", role: "Writer", purpose: "Writes the docs", team: "Docs", size: "large", skills: "docs, editing", startingMemory: "The owner likes short answers.", notes: "Start Monday", reportsTo: "Nobody here" };

  it("after a reload, the window reads HR's latest plan, fills every field it gave, and sends it to HR with skills and starting memory", async () => {
    window.history.pushState({}, "", "/");
    const api = fakeApi({ agents: vi.fn(async () => [hr]), hirePlan: vi.fn(async () => ({ conversationId: "dm-echo", agentId: "hr", at: T, plan, tainted: false })) });
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    await waitFor(() => expect(screen.getByTestId("sidebar-footer")).toHaveTextContent("1 agent"));
    fireEvent.click(screen.getByTestId("new-agent"));
    await waitFor(() => expect(screen.getByTestId("hire-name")).toHaveValue("Ada"));
    expect(api.hirePlan).toHaveBeenCalledWith("dm-echo");
    expect(screen.getByTestId("hire-role")).toHaveValue("Writer");
    expect(screen.getByTestId("hire-purpose")).toHaveValue("Writes the docs");
    expect(screen.getByTestId("hire-team")).toHaveValue("Docs");
    expect(screen.getByTestId("hire-size")).toHaveValue("large");
    expect(screen.getByTestId("hire-skills")).toHaveValue("docs, editing");
    expect(screen.getByTestId("hire-memory")).toHaveValue("The owner likes short answers.");
    expect(screen.getByTestId("hire-manager")).toHaveValue(""); // "Nobody here" isn't an agent: it stays with the owner
    expect(screen.getByTestId("hire-plan-from-hr")).toHaveTextContent("HR filled this in at");
    expect(screen.queryByTestId("hire-plan-tainted")).toBeNull();
    // HR's note is HR's words: shown as text from HR, never put in the owner's own "Anything else".
    expect(screen.getByTestId("hire-plan-note")).toHaveTextContent("Start Monday");
    expect(screen.getByTestId("hire-notes")).toHaveValue("");
    // Back to the chat keeps the draft; the bar above the message box brings it back.
    fireEvent.change(screen.getByTestId("hire-team"), { target: { value: "Docs team" } });
    fireEvent.click(screen.getByTestId("plan-back"));
    expect(screen.getByTestId("hire-plan")).not.toBeVisible();
    fireEvent.click(screen.getByTestId("plan-open"));
    expect(screen.getByTestId("hire-plan")).toBeVisible();
    expect(screen.getByTestId("hire-team")).toHaveValue("Docs team");
    fireEvent.change(screen.getByTestId("hire-role"), { target: { value: "Editor" } }); // the owner can still change it
    fireEvent.click(screen.getByTestId("hire-submit"));
    await waitFor(() => expect(api.postMessage).toHaveBeenCalled());
    const body = JSON.stringify((api.postMessage as unknown as ReturnType<typeof vi.fn>).mock.calls[0]![1]);
    expect(body).toContain("Role: Editor");
    expect(body).toContain("Skills: docs, editing");
    expect(body).toContain("Starting memory: The owner likes short answers.");
    expect(body).not.toContain("Start Monday");
    // Sent: the same plan doesn't fill the window again on the next + Hire.
    await waitFor(() => expect(screen.queryByTestId("hire-plan")).toBeNull());
    fireEvent.click(screen.getByTestId("new-agent"));
    await screen.findByTestId("hire-plan");
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByTestId("hire-name")).toHaveValue("");
    expect(screen.queryByTestId("hire-plan-from-hr")).toBeNull();
  });

  it("a plan whose live event was missed still opens the window when HR's reply arrives; an older plan doesn't open it by itself", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    let plan: unknown = { conversationId: "dm-echo", agentId: "hr", at: "2026-12-06T09:00:00.000Z", plan: { name: "Old" }, tainted: false };
    const api = fakeApi({ agents: vi.fn(async () => [hr]), hirePlan: vi.fn(async () => plan) });
    const esBefore = FakeES.last;
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    await waitFor(() => expect(api.hirePlan).toHaveBeenCalledWith("dm-echo"));
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByTestId("hire-plan")).toBeNull(); // made before this page opened
    plan = { conversationId: "dm-echo", agentId: "hr", at: T, plan: { name: "Cy" }, tainted: false };
    const es = await newStream(esBefore);
    es.emit({ id: 1, type: "message", message: m(2, "Here is a plan.", { senderRole: "agent", senderName: "HR", senderId: "hr" }) });
    await waitFor(() => expect(screen.getByTestId("hire-name")).toHaveValue("Cy"));
  });

  it("a live plan from HR opens the window beside HR's chat, and a tainted one says to check it", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    const api = fakeApi({ agents: vi.fn(async () => [hr]) });
    const esBefore = FakeES.last;
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} />);
    await waitFor(() => expect(screen.getByTestId("sidebar-footer")).toHaveTextContent("1 agent"));
    expect(screen.queryByTestId("hire-plan")).toBeNull();
    // QA on 388396f4: emit on this App's own stream, not on whatever FakeES.last is yet (an event sent before the stream's effect
    // ran went to the previous test's stream and was lost, so the waits below ran out under a loaded parallel run).
    const es = await newStream(esBefore);
    es.emit({ id: 1, type: "hire_plan", plan: { conversationId: "dm-echo", agentId: "hr", at: T, plan: { name: "Bo", role: "Tester" }, tainted: true } });
    await waitFor(() => expect(screen.getByTestId("hire-name")).toHaveValue("Bo"));
    expect(screen.getByTestId("hire-role")).toHaveValue("Tester");
    expect(screen.getByTestId("hire-plan-tainted")).toBeInTheDocument();
    // A newer plan replaces the fields HR gives again.
    es.emit({ id: 2, type: "hire_plan", plan: { conversationId: "dm-echo", agentId: "hr", at: "2026-12-06T10:43:00.000Z", plan: { role: "Lead tester" }, tainted: false } });
    await waitFor(() => expect(screen.getByTestId("hire-role")).toHaveValue("Lead tester"));
    expect(screen.getByTestId("hire-name")).toHaveValue("Bo");
    expect(screen.queryByTestId("hire-plan-tainted")).toBeNull();
  });
});

describe("App: web tag", () => {
  it("shows Web in the DM header only when web access is on", async () => {
    window.history.pushState({}, "", "/c/dm-echo");
    const a = { id: "ada", name: "ada", kind: "container", role: "worker", providerId: "fake", model: "m", status: "idle", dmId: "dm-echo", resources: { cpus: 1, memoryMb: 2048 }, workingIn: [], web: true, browser: false, profile: { role: "", description: "", instructions: "" } };
    render(<App api={fakeApi({ agents: vi.fn(async () => [a]) })} EventSourceImpl={FakeES as never} pollMs={0} />);
    expect(await screen.findByTestId("web-tag")).toHaveTextContent("Web");
  });
});
