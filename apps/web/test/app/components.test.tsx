import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { setLocale } from "../../src/i18n";
import { describe, expect, it, vi } from "vitest";
import { MessageBox as Composer } from "../../src/MessageBox";
import { MessagePane } from "../../src/MessagePane";
import { Sidebar } from "../../src/Sidebar";
import type { ConversationView, MessageView } from "../../src/contract";

const msg = (seq: number, extra: Partial<MessageView> = {}): MessageView => ({
  conversationId: "r", seq, senderId: "p1", senderName: "Ann", senderRole: "member",
  text: `text ${seq}`, createdAt: "2026-12-03T10:00:00Z", attachments: [], ...extra,
});
const conv = (id: string, kind: ConversationView["kind"], unread: number, title = id): ConversationView => ({
  id, kind, title, unread, lastSeq: 0, lastMessageAt: null, memberIds: [], lastPreview: "",
});

describe("MessagePane", () => {
  it("shows top-level messages only; replies live in the thread panel", () => {
    render(<MessagePane conversationId="r" messages={[msg(1), msg(2, { parentSeq: 1 }), msg(3)]} isOwner />);
    const items = screen.getAllByTestId("message");
    expect(items).toHaveLength(2);
    expect(items.map((i) => i.getAttribute("data-seq"))).toEqual(["1", "3"]);
  });
  it("shows the reply count on a parent", () => {
    render(<MessagePane conversationId="r" messages={[msg(1, { replyCount: 3 })]} isOwner />);
    expect(screen.getByTestId("message")).toHaveTextContent("3 replies");
  });
  it("renders the author name as plain text", () => {
    render(<MessagePane conversationId="r" messages={[msg(1, { senderName: "<b>Bob</b>" })]} isOwner />);
    expect(screen.getByTestId("message").querySelector("b")).toBeNull();
    expect(screen.getByTestId("message")).toHaveTextContent("<b>Bob</b>");
  });
  it("renders message text as safe markdown", () => {
    render(<MessagePane conversationId="r" messages={[msg(1, { text: "see <script>x</script> and **hi**" })]} isOwner />);
    expect(screen.getByTestId("message").querySelector("script")).toBeNull();
    expect(screen.getByText("hi").tagName).toBe("STRONG");
  });
  it("shows a system notice from its code and ignores the server text", () => {
    render(<MessagePane conversationId="r" messages={[msg(1, { senderRole: "system", noticeCode: "paused-fan-out", text: "<img src=x onerror=alert(1)> from the server" })]} isOwner={false} />);
    const el = screen.getByTestId("message");
    expect(el).not.toHaveTextContent("from the server");
    expect(el.querySelector("img")).toBeNull();
    expect(el.textContent!.length).toBeGreaterThan(5);
  });
  it("a member gets a generic fixed text for a notice code it does not know", () => {
    render(<MessagePane conversationId="r" messages={[msg(1, { senderRole: "system", noticeCode: "brand-new-code" as never, text: "server text" })]} isOwner={false} />);
    expect(screen.getByTestId("message")).not.toHaveTextContent("server text");
    expect(screen.getByTestId("message")).toHaveTextContent("A system notice.");
  });
  it("the owner reads the server's own words in a system message, as plain text (a reminder, a failed turn's reason)", () => {
    const { rerender } = render(<MessagePane conversationId="r" messages={[msg(1, { senderRole: "system", text: "Reminder: <b>check</b> the build" })]} isOwner />);
    const el = screen.getByTestId("message");
    expect(el).toHaveTextContent("Reminder: <b>check</b> the build");
    expect(el.querySelector("b")).toBeNull();
    rerender(<MessagePane conversationId="r" messages={[msg(1, { senderRole: "system", noticeCode: "agent-failed", text: "open1 could not answer: the model is not supported." })]} isOwner />);
    expect(screen.getByTestId("message")).toHaveTextContent("open1 could not answer: the model is not supported.");
    rerender(<MessagePane conversationId="r" messages={[msg(1, { senderRole: "system", noticeCode: "agent-failed", text: "  " })]} isOwner />);
    expect(screen.getByTestId("message")).toHaveTextContent("An agent could not finish its turn.");
  });
  it("shows the tainted marker and work log only to the owner", () => {
    const m = msg(1, { tainted: true, workLog: [{ kind: "tool", tool: "read", text: "secret step" }] });
    const { rerender } = render(<MessagePane conversationId="r" messages={[m]} isOwner />);
    expect(screen.getByTestId("message")).toHaveTextContent("secret step");
    expect(screen.getByTestId("post-tainted")).toHaveTextContent("read outside content");
    expect(screen.getByTestId("message")).not.toHaveTextContent("tainted");
    rerender(<MessagePane conversationId="r" messages={[m]} isOwner={false} />);
    expect(screen.getByTestId("message")).not.toHaveTextContent("secret step");
    expect(screen.queryByTestId("post-tainted")).toBeNull();
  });
  // [automapal-orcie-be-2] byo-agents §9.3: the steps an external agent published under its claim, collapsed under the reply.
  const steps = [
    { step: "plan", status: "done", ms: 1_000 }, { step: "search", status: "done", ms: 20_000, publicNote: "found <b>3</b>" },
    { step: "read", status: "done", ms: 10_000 }, { step: "edit", status: "failed", ms: 9_600 },
    { step: "lint", status: "skipped" }, { step: "test", status: "running", ms: 400 },
  ] as const;
  it("shows an agent's steps as a collapsed list with the count and total time, to everyone (en)", () => {
    const m = msg(1, { senderRole: "agent", steps });
    const { rerender } = render(<MessagePane conversationId="r" messages={[m]} isOwner={false} />);
    const list = screen.getByTestId("post-steps");
    expect(list.tagName).toBe("DETAILS");
    expect(list.hasAttribute("open")).toBe(false);
    expect(within(list).getByText("6 steps, 41 s")).toBeTruthy();
    expect(within(list).getAllByRole("listitem")).toHaveLength(6);
    expect(list).toHaveTextContent("found <b>3</b>");
    expect(list.querySelector("b")).toBeNull();
    rerender(<MessagePane conversationId="r" messages={[msg(1, { senderRole: "agent" })]} isOwner />);
    expect(screen.queryByTestId("post-steps")).toBeNull();
    rerender(<MessagePane conversationId="r" messages={[msg(1, { senderRole: "agent", steps: [] })]} isOwner />);
    expect(screen.queryByTestId("post-steps")).toBeNull();
  });
  it("shows the steps summary in 简体中文", () => {
    act(() => setLocale("zh-CN"));
    try {
      render(<MessagePane conversationId="r" messages={[msg(1, { senderRole: "agent", steps })]} isOwner />);
      expect(screen.getByTestId("post-steps")).toHaveTextContent("6 个步骤，41 秒");
    } finally { act(() => setLocale("en")); }
  });
  it("shows pending sends from the outbox below the messages", () => {
    render(<MessagePane conversationId="r" messages={[msg(1)]} isOwner pending={[{ clientId: "l1", clientMessageId: "c1", conversationId: "r", text: "sending…", state: "sending" }]} />);
    expect(screen.getByTestId("pending-message")).toHaveTextContent("sending…");
  });
  it("only links an attachment under the API prefix and shows others as plain names", () => {
    render(<MessagePane conversationId="r" messages={[msg(1, { attachments: [
      { url: "/api/files/f1", contentType: "application/pdf", name: "a.pdf", size: 1 },
      { url: "https://evil.example/x", contentType: "application/pdf", name: "b.pdf", size: 1 },
      { url: "//evil.example/x", contentType: "application/pdf", name: "c.pdf", size: 1 },
    ] })]} isOwner />);
    const links = screen.getByTestId("message").querySelectorAll("a");
    expect(Array.from(links).map((a) => a.getAttribute("href"))).toEqual(["/api/files/f1"]);
    expect(screen.getByTestId("message")).toHaveTextContent("b.pdf");
  });
});

describe("Sidebar", () => {
  const list = [conv("dm-a", "owner-dm", 2, "Ann"), conv("room1", "room", 1, "Team"), conv("pair1", "agent-pair", 5, "Ann and Bob")];
  it("groups direct messages, rooms and agent chats", () => {
    render(<Sidebar conversations={list} selectedId={undefined} onSelect={() => undefined} />);
    expect(within(screen.getByTestId("section-direct")).getAllByTestId("conversation-item")).toHaveLength(1);
    expect(within(screen.getByTestId("section-rooms")).getAllByTestId("conversation-item")).toHaveLength(1);
    expect(within(screen.getByTestId("section-agent-chats")).getAllByTestId("conversation-item")).toHaveLength(1);
  });
  it("leaves agent chats out of the owner's unread total", () => {
    render(<Sidebar conversations={list} selectedId={undefined} onSelect={() => undefined} />);
    expect(screen.getByTestId("unread-total")).toHaveTextContent("3");
  });
  it("marks the selected conversation and reports clicks", () => {
    const onSelect = vi.fn();
    render(<Sidebar conversations={list} selectedId="room1" onSelect={onSelect} />);
    const items = screen.getAllByTestId("conversation-item");
    expect(items.find((i) => i.getAttribute("aria-current") === "page")).toHaveTextContent("Team");
    fireEvent.click(items[0]!);
    expect(onSelect).toHaveBeenCalled();
  });
  it("renders conversation titles as plain text", () => {
    render(<Sidebar conversations={[conv("x", "room", 0, "<i>hi</i>")]} selectedId={undefined} onSelect={() => undefined} />);
    expect(screen.getByTestId("conversation-item").querySelector("i")).toBeNull();
  });
});

describe("Composer", () => {
  it("sends the trimmed text and clears the box", () => {
    const onSend = vi.fn();
    render(<Composer onSend={onSend} />);
    const box = screen.getByTestId("composer-input") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "  hello  " } });
    fireEvent.click(screen.getByTestId("composer-send"));
    expect(onSend).toHaveBeenCalledWith("hello");
    expect(box.value).toBe("");
  });
  it("does not send an empty message", () => {
    const onSend = vi.fn();
    render(<Composer onSend={onSend} />);
    fireEvent.click(screen.getByTestId("composer-send"));
    expect(onSend).not.toHaveBeenCalled();
  });
  it("sends on Enter and keeps Shift+Enter for a new line", () => {
    const onSend = vi.fn();
    render(<Composer onSend={onSend} />);
    const box = screen.getByTestId("composer-input");
    fireEvent.change(box, { target: { value: "a" } });
    fireEvent.keyDown(box, { key: "Enter", shiftKey: true });
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: "Enter" });
    expect(onSend).toHaveBeenCalledWith("a");
  });
  it("is disabled when signed out", () => {
    render(<Composer onSend={() => undefined} disabled />);
    expect(screen.getByTestId("composer-input")).toBeDisabled();
    expect(screen.getByTestId("composer-send")).toBeDisabled();
  });
  it("caps the text at the contract's limit", () => {
    render(<Composer onSend={() => undefined} />);
    expect(screen.getByTestId("composer-input").getAttribute("maxlength")).toBe("8000");
  });
});

describe("Sidebar HR pin", () => {
  const list = [conv("dm-bob", "owner-dm", 0, "Bob"), conv("dm-hr", "owner-dm", 0, "HR"), conv("dm-ann", "owner-dm", 0, "Ann")];
  it("puts the HR direct message first and marks it", () => {
    render(<Sidebar conversations={list} selectedId={undefined} onSelect={() => undefined} hrDmId="dm-hr" />);
    const items = within(screen.getByTestId("section-direct")).getAllByTestId("conversation-item");
    expect(items[0]).toHaveAttribute("data-id", "dm-hr");
    expect(items[0]).toHaveAttribute("data-pinned", "true");
    expect(items[1]).not.toHaveAttribute("data-pinned");
  });
  it("keeps the order of the rest", () => {
    render(<Sidebar conversations={list} selectedId={undefined} onSelect={() => undefined} hrDmId="dm-hr" />);
    const ids = within(screen.getByTestId("section-direct")).getAllByTestId("conversation-item").map((i) => i.getAttribute("data-id"));
    expect(ids).toEqual(["dm-hr", "dm-bob", "dm-ann"]);
  });
  it("changes nothing when there is no HR agent", () => {
    render(<Sidebar conversations={list} selectedId={undefined} onSelect={() => undefined} />);
    const ids = within(screen.getByTestId("section-direct")).getAllByTestId("conversation-item").map((i) => i.getAttribute("data-id"));
    expect(ids).toEqual(["dm-bob", "dm-hr", "dm-ann"]);
  });
  it("never pins a conversation that is not a direct message", () => {
    render(<Sidebar conversations={[conv("room1", "room", 0, "Team")]} selectedId={undefined} onSelect={() => undefined} hrDmId="room1" />);
    expect(screen.getByTestId("conversation-item")).not.toHaveAttribute("data-pinned");
  });
});
