// What a member sees (owner decision, Dec 7): no owner-only controls, a read-only note instead of a composer that fails, and a reason
// for every refused post. The backend enforces all of it; this is only what the page shows.
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../../src/App";
import { ApiError, type Api } from "../../src/api";
import { PendingItem, unsentReason } from "../../src/MessagePane";
import { t } from "../../src/i18n";
import { sendMessage } from "../../src/send";
import { Outbox } from "../../src/outbox";
import { ThreadPanel } from "../../src/ThreadPanel";
import { MessagePane } from "../../src/MessagePane";
import type { MessageView } from "../../src/contract";

class FakeES { onmessage = null; onerror = null; onopen = null; constructor(public url: string) {} close() { /* */ } }
afterEach(() => { window.history.replaceState({}, "", "/"); });

const room = { id: "room1", kind: "room", title: "General", unread: 0, lastSeq: 0, lastMessageAt: null, memberIds: [] };
function memberApi(post: () => Promise<unknown>) {
  return {
    session: vi.fn(async () => ({ personId: "m", displayName: "Mia", role: "member", secondFactorPassed: true, csrfToken: "t" })),
    conversations: vi.fn(async () => [room]),
    messages: vi.fn(async () => []),
    agents: vi.fn(async () => []),
    people: vi.fn(async () => []),
    authMethods: vi.fn(async () => ({ google: false })),
    peers: vi.fn(async () => []),
    providers: vi.fn(async () => []),
    version: vi.fn(async () => ({ version: "dev" })),
    postMessage: vi.fn(post),
    csrfToken: () => "t",
  } as unknown as Api & { postMessage: ReturnType<typeof vi.fn> };
}
const mount = (api: Api, extra: Record<string, unknown> = {}) => {
  window.history.replaceState({}, "", "/c/room1");
  return render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner={false} {...extra} />);
};

describe("unsentReason", () => {
  it.each([
    ["cannot_send", "hasn't let you post"], ["rate_limited", "Too many messages"], ["http_429", "Too many messages"],
    ["archived", "archived"], ["http_403", "can't post"],
  ])("%s says why", (code, text) => { expect(unsentReason(code)).toContain(text); });
  it("an unknown or missing reason says nothing extra, and never shows server text", () => {
    expect(unsentReason(undefined)).toBe("");
    expect(unsentReason("member_budget")).toBe(""); // the members' daily budget is gone (owner, Dec 8)
    expect(unsentReason("<b>x</b> from the server")).toBe("");
  });
});

describe("a refused post", () => {
  it("keeps the server's code in the outbox, and the failed message shows the reason", async () => {
    const outbox = new Outbox();
    const api = { postMessage: vi.fn(async () => { throw new ApiError(403, "cannot_send"); }) } as unknown as Api;
    await sendMessage(api, outbox, "room1", "hi");
    const p = outbox.pending("room1")[0]!;
    expect([p.state, p.error]).toEqual(["failed", "cannot_send"]);
    render(<ul><PendingItem p={p} onRetry={() => undefined} onDiscard={() => undefined} /></ul>);
    expect(screen.getByTestId("pending-reason")).toHaveTextContent("Not sent. The owner hasn't let you post here.");
  });
  it("a refusal with no known reason still just says Not sent.", () => {
    render(<ul><PendingItem p={{ clientId: "l", clientMessageId: "m", conversationId: "r", text: "hi", state: "failed", error: "weird" }} /></ul>);
    expect(screen.getByTestId("pending-reason")).toHaveTextContent(/^Not sent\.$/);
  });  // GOAL #1659 [automapal-orcie-be]: a member DM refused for sharing says why, naming the agent when the pane knows it.
  it.each([
    ["agent_rooms_only", "Nova", "Not sent. Nova is shared with some rooms only. Talk to it there."],
    ["agent_rooms_only", undefined, "Not sent. This agent is shared with some rooms only. Talk to it there."],
    ["agent_not_shared", "Nova", "Not sent. Nova is no longer shared with you."],
    ["agent_not_shared", undefined, "Not sent. This agent is no longer shared with you."],
  ])("a DM refused with %s (agent %s) says why", async (code, agent, text) => {
    const outbox = new Outbox();
    const api = { postMessage: vi.fn(async () => { throw new ApiError(403, code); }) } as unknown as Api;
    await sendMessage(api, outbox, "dm1", "hi");
    render(<ul><PendingItem p={outbox.pending("dm1")[0]!} agent={agent} /></ul>);
    expect(screen.getByTestId("pending-reason")).toHaveTextContent(text);
  });
  it("the zh-CN words for both refusals exist and name the agent", () => {
    expect(t("unsent.agent_rooms_only", undefined, "zh-CN")).toContain("仅共享给部分房间");
    expect(t("unsent.agent_not_shared", undefined, "zh-CN")).toContain("不再共享给你");
    expect(t("sharing.roomsOnly", { agent: "Nova" }, "zh-CN")).toContain("Nova");
  });
});

// Lead's nit on #1876 [automapal-orcie-be]: App passes the DM's agent to MessagePane, which passes it to the failed message.
describe("a member DM refused for sharing, through App", () => {
  it.each([
    ["agent_rooms_only", "Not sent. Nova is shared with some rooms only. Talk to it there."],
    ["agent_not_shared", "Not sent. Nova is no longer shared with you."],
  ])("%s names the DM's agent", async (code, text) => {
    const api = memberApi(async () => { throw new ApiError(403, code); });
    (api.conversations as ReturnType<typeof vi.fn>).mockResolvedValue([{ ...room, id: "dm1", kind: "member-dm", title: "Nova" }]);
    window.history.replaceState({}, "", "/c/dm1");
    render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner={false} />);
    fireEvent.change(await screen.findByTestId("composer-input"), { target: { value: "hi" } });
    fireEvent.click(screen.getByTestId("composer-send"));
    expect(await screen.findByTestId("pending-reason")).toHaveTextContent(text);
  });
});

describe("a member in a room", () => {
  it("sees no Hire, no create-room, and no hiring words; does see the Org chart row (#279) in the empty list", async () => {
    mount(memberApi(async () => ({})));
    await screen.findByTestId("section-rooms");
    expect(screen.queryByTestId("hire-top")).toBeNull();
    expect(screen.queryByTestId("new-room")).toBeNull();
    expect(screen.queryByTestId("new-agent")).toBeNull();
    // #279 [automapal-orcie-frontend]: a member opens the org tree of the agents that report to them.
    expect(screen.getByTestId("open-org")).toBeTruthy();
    expect(document.body.textContent).not.toContain("Hire one to get started");
  });
  it("sees the read-only note, not a composer, when the session says they can't post", async () => {
    mount(memberApi(async () => ({})), { canSend: false });
    expect(await screen.findByTestId("read-only-note")).toHaveTextContent("You can read this room. Ask the owner to let you post.");
    expect(screen.queryByTestId("composer-input")).toBeNull();
  });
  it("sees a composer when they may post, and the note appears once the server refuses a post", async () => {
    const api = memberApi(async () => { throw new ApiError(403, "cannot_send"); });
    mount(api);
    const input = await screen.findByTestId("composer-input");
    expect(screen.queryByTestId("read-only-note")).toBeNull();
    fireEvent.change(input, { target: { value: "hi" } });
    fireEvent.click(screen.getByTestId("composer-send"));
    await waitFor(() => expect(api.postMessage).toHaveBeenCalled());
    expect(await screen.findByTestId("read-only-note")).toBeInTheDocument();
    expect(screen.getByTestId("pending-reason")).toHaveTextContent("The owner hasn't let you post here.");
  });
});

describe("the read-only note is not permanent", () => {
  it("refused, then Try again brings the composer back, and the server decides again on the next post", async () => {
    const api = memberApi(async () => { throw new ApiError(403, "cannot_send"); });
    mount(api);
    fireEvent.change(await screen.findByTestId("composer-input"), { target: { value: "hi" } });
    fireEvent.click(screen.getByTestId("composer-send"));
    fireEvent.click(await screen.findByTestId("read-only-retry"));
    expect(await screen.findByTestId("composer-input")).toBeInTheDocument();
    expect(screen.queryByTestId("read-only-note")).toBeNull();
    api.postMessage.mockImplementation(async () => ({}));
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "again" } });
    fireEvent.click(screen.getByTestId("composer-send"));
    await waitFor(() => expect(api.postMessage).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId("read-only-note")).toBeNull();
  });
  it("a session re-read that says canSend:true brings the composer back without Try again", async () => {
    const api = memberApi(async () => { throw new ApiError(403, "cannot_send"); });
    window.history.replaceState({}, "", "/c/room1");
    const el = (extra: Record<string, unknown>) => <App api={api} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner={false} {...extra} />;
    const { rerender } = render(el({}));
    fireEvent.change(await screen.findByTestId("composer-input"), { target: { value: "hi" } });
    fireEvent.click(screen.getByTestId("composer-send"));
    await screen.findByTestId("read-only-note");
    rerender(el({ canSend: true }));
    expect(await screen.findByTestId("composer-input")).toBeInTheDocument();
    expect(screen.queryByTestId("read-only-note")).toBeNull();
    // and the refusal is forgotten, not just hidden: a session that no longer says anything doesn't bring the note back
    rerender(el({}));
    expect(screen.getByTestId("composer-input")).toBeInTheDocument();
    expect(screen.queryByTestId("read-only-note")).toBeNull();
  });
  it("when the session itself says canSend:false there is nothing to retry, and canSend:true shows the composer", async () => {
    const { unmount } = mount(memberApi(async () => ({})), { canSend: false });
    await screen.findByTestId("read-only-note");
    expect(screen.queryByTestId("read-only-retry")).toBeNull();
    unmount();
    mount(memberApi(async () => ({})), { canSend: true });
    expect(await screen.findByTestId("composer-input")).toBeInTheDocument();
  });
});

describe("threads for a member", () => {
  const m = (seq: number, extra: Partial<MessageView> = {}): MessageView => ({
    seq, conversationId: "room1", senderId: "a", senderName: "Ann", senderRole: "agent", text: `text ${seq}`, createdAt: "2026-12-03T10:00:00Z", attachments: [], ...extra,
  } as MessageView);
  it("can read a thread but has no reply box, for the owner there is one", () => {
    const props = { parent: m(1), replies: [m(2, { parentSeq: 1 })], onReply: () => undefined, onClose: () => undefined };
    const { unmount } = render(<ThreadPanel {...props} isOwner={false} />);
    expect(screen.getByTestId("thread-reply")).toBeInTheDocument();
    expect(screen.getByTestId("thread-read-only")).toBeInTheDocument();
    expect(screen.queryByTestId("thread-composer-input")).toBeNull();
    unmount();
    render(<ThreadPanel {...props} isOwner />);
    expect(screen.getByTestId("thread-composer-input")).toBeInTheDocument();
    expect(screen.queryByTestId("thread-read-only")).toBeNull();
  });
  it("a member gets no 'Reply in thread' action, but still opens a thread that has replies", () => {
    const open = vi.fn();
    render(<MessagePane conversationId="room1" messages={[m(1, { replyCount: 2 } as never)]} isOwner={false} onOpenThread={open} />);
    expect(screen.queryByTestId("reply-action")).toBeNull();
    fireEvent.click(screen.getByTestId("open-thread"));
    expect(open).toHaveBeenCalledWith(1);
  });
});

describe("member polish (landing, header, buttons)", () => {
  it("a member on / sees a one-line pointer, or says nothing is shared", async () => {
    window.history.replaceState({}, "", "/");
    const { unmount } = render(<App api={memberApi(async () => ({}))} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner={false} />);
    expect(await screen.findByTestId("member-landing")).toHaveTextContent("Pick a room on the left.");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Pick a room on the left.");
    unmount();
    const none = memberApi(async () => ({}));
    (none as unknown as { conversations: unknown }).conversations = vi.fn(async () => []);
    render(<App api={none} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner={false} />);
    expect(await screen.findByTestId("member-landing")).toHaveTextContent("No rooms shared with you.");
  });
  it("the owner has no member landing", async () => {
    window.history.replaceState({}, "", "/");
    render(<App api={memberApi(async () => ({}))} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner />);
    await screen.findByTestId("section-rooms");
    expect(screen.queryByTestId("member-landing")).toBeNull();
  });
  it("a member's room with no agents says so for them, not the owner's empty state", async () => {
    mount(memberApi(async () => ({})), { canSend: true });
    await screen.findByTestId("section-rooms");
    await waitFor(() => expect(document.body.textContent).toContain("No agent in this room for you"));
    expect(document.body.textContent).not.toContain("Add agents");
    expect(document.body.textContent).not.toContain("No agents in #General");
  });
  it("the failed message keeps Retry and Delete as buttons that never wrap", () => {
    render(<ul><PendingItem p={{ clientId: "c", conversationId: "room1", text: "x", state: "failed", error: "rate_limited" } as never} onRetry={() => undefined} onDiscard={() => undefined} /></ul>);
    expect(screen.getByTestId("pending-reason")).toHaveClass("pending-reason");
    const css = require("node:fs").readFileSync(require("node:path").join(__dirname, "../../src/styles.css"), "utf8") as string;
    expect(css).toMatch(/\.post-outgoing-state button \{ white-space: nowrap; flex-shrink: 0; \}/);
    expect(css).toMatch(/\.read-only-note \{[^}]*padding/);
  });
});

describe("member wording after a room is taken away", () => {
  const goneMount = (api: Api, isOwner = false, extra: Record<string, unknown> = {}) => {
    window.history.replaceState({}, "", "/c/gone");
    return render(<App api={api} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner={isOwner} {...extra} />);
  };
  it("says the owner no longer shares it, offers the first room they still have, and never mentions Home", async () => {
    goneMount(memberApi(async () => ({})));
    expect(await screen.findByTestId("unknown-conversation")).toHaveTextContent("The owner no longer shares this room with you.");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("The owner no longer shares this room with you.");
    expect(screen.queryByTestId("unknown-home")).toBeNull();
    fireEvent.click(screen.getByTestId("unknown-first-room"));
    await waitFor(() => expect(window.location.pathname).toBe("/c/room1"));
  });
  it("with no room left it offers nothing to open", async () => {
    const api = memberApi(async () => ({}));
    (api as unknown as { conversations: unknown }).conversations = vi.fn(async () => []);
    goneMount(api);
    expect(await screen.findByTestId("unknown-conversation")).toHaveTextContent("The owner no longer shares this room with you.");
    expect(screen.queryByTestId("unknown-first-room")).toBeNull();
    expect(screen.queryByTestId("unknown-home")).toBeNull();
  });
  it("the owner still sees the plain not-found words and Go to Home", async () => {
    goneMount(memberApi(async () => ({})), true);
    expect(await screen.findByTestId("unknown-conversation")).toHaveTextContent("That conversation could not be found.");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("That conversation could not be found.");
    expect(screen.getByTestId("unknown-home")).toBeInTheDocument();
  });
  it("the notice is also in the sidebar, where a phone lands, and Dismiss clears it", async () => {
    goneMount(memberApi(async () => ({})));
    const n = await screen.findByTestId("member-notice");
    expect(n).toHaveTextContent("The owner no longer shares this room with you.");
    fireEvent.click(screen.getByTestId("member-notice-dismiss"));
    expect(screen.queryByTestId("member-notice")).toBeNull();
  });
  it("no notice for a room that is open, or for the owner", async () => {
    mount(memberApi(async () => ({})), { canSend: true });
    await screen.findByTestId("section-rooms");
    expect(screen.queryByTestId("member-notice")).toBeNull();
  });
});

describe("two-factor set-up is the owner's", () => {
  const props = { onSetUpTwoFactor: () => undefined, onTwoFactorDone: () => undefined, twoFactor: { enrolled: false } };
  it("a member's sidebar has no 'Set up two-factor', the owner's does", async () => {
    const m = mount(memberApi(async () => ({})), props);
    await screen.findByTestId("section-rooms");
    expect(screen.queryByTestId("twofa-setup")).toBeNull();
    m.unmount();
    window.history.replaceState({}, "", "/c/room1");
    render(<App api={memberApi(async () => ({}))} EventSourceImpl={FakeES as never} pollMs={0} versionPollMs={0} isOwner {...props} />);
    expect(await screen.findByTestId("twofa-setup")).toBeInTheDocument();
  });
});

describe("no room limit (owner, Dec 8)", () => {
  const ok = (extra: Record<string, unknown> = {}) => ({ message: { conversationId: "room1", seq: 1, senderId: "m", senderName: "Mia", senderRole: "member", text: "hi", createdAt: "2026-12-08T10:00:00Z", attachments: [], lastReplyAt: null }, ...extra });
  it("shows no notice under the message box, even if a server still sends the old one", async () => {
    const api = memberApi(async () => ok({ notice: "You've reached this room's limit for now. Try again later." }));
    mount(api);
    fireEvent.change(await screen.findByTestId("composer-input"), { target: { value: "hi" } });
    fireEvent.click(screen.getByTestId("composer-send"));
    await waitFor(() => expect(api.postMessage).toHaveBeenCalled());
    expect(screen.queryByTestId("post-notice")).toBeNull();
    expect(screen.queryByText(/limit for now/)).toBeNull();
  });
});
