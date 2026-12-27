import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ThreadPanel } from "../../src/ThreadPanel";
import type { MessageView } from "../../src/contract";

const msg = (seq: number, extra: Partial<MessageView> = {}): MessageView => ({
  conversationId: "r", seq, senderId: "p1", senderName: "Ann", senderRole: "member",
  text: `text ${seq}`, createdAt: "2026-12-03T10:00:00Z", attachments: [], lastReplyAt: null, ...extra,
});

describe("ThreadPanel", () => {
  it("shows the parent and its replies in order", () => {
    render(<ThreadPanel parent={msg(1)} replies={[msg(3, { parentSeq: 1 }), msg(2, { parentSeq: 1 })]} isOwner onReply={() => undefined} onClose={() => undefined} />);
    expect(screen.getByTestId("thread-parent")).toHaveTextContent("text 1");
    expect(screen.getAllByTestId("thread-reply").map((r) => r.getAttribute("data-seq"))).toEqual(["2", "3"]);
  });
  it("renders reply text as safe markdown", () => {
    render(<ThreadPanel parent={msg(1)} replies={[msg(2, { parentSeq: 1, text: "see <script>x</script> and **b**" })]} isOwner onReply={() => undefined} onClose={() => undefined} />);
    expect(screen.getByTestId("thread-reply").querySelector("script")).toBeNull();
    expect(screen.getByText("b").tagName).toBe("STRONG");
  });
  it("sends a reply through the composer", () => {
    const onReply = vi.fn();
    render(<ThreadPanel parent={msg(1)} replies={[]} isOwner onReply={onReply} onClose={() => undefined} />);
    fireEvent.change(screen.getByTestId("thread-composer-input"), { target: { value: "hi" } });
    fireEvent.click(screen.getByTestId("thread-composer-send"));
    expect(onReply).toHaveBeenCalledWith("hi");
  });
  it("stays open with an error notice when a refresh failed, and still allows replying", () => {
    const onReply = vi.fn();
    render(<ThreadPanel parent={msg(1)} replies={[msg(2, { parentSeq: 1 })]} isOwner error="refresh failed" onReply={onReply} onClose={() => undefined} />);
    expect(screen.getByTestId("thread-error")).toBeInTheDocument();
    expect(screen.getByTestId("thread-reply")).toBeInTheDocument();
    fireEvent.change(screen.getByTestId("thread-composer-input"), { target: { value: "still here" } });
    fireEvent.click(screen.getByTestId("thread-composer-send"));
    expect(onReply).toHaveBeenCalledWith("still here");
  });
  it("shows pending replies from the outbox", () => {
    render(<ThreadPanel parent={msg(1)} replies={[]} isOwner pending={[{ clientId: "l1", clientMessageId: "c1", conversationId: "r", text: "sending", state: "sending" }]} onReply={() => undefined} onClose={() => undefined} />);
    expect(screen.getByTestId("pending-message")).toHaveTextContent("sending");
  });
  it("closes", () => {
    const onClose = vi.fn();
    render(<ThreadPanel parent={msg(1)} replies={[]} isOwner onReply={() => undefined} onClose={onClose} />);
    fireEvent.click(screen.getByTestId("thread-close"));
    expect(onClose).toHaveBeenCalled();
  });
});

// Room chat a11y [automapal-orcie-fe]: Esc closes the panel, except the Esc that closes the composer's mention list; a reply
// sent with the Send button (which then turns disabled) leaves focus in the reply box, not on <body>.
describe("ThreadPanel keyboard", () => {
  it("closes on Esc but not on the mention list's Esc", () => {
    const onClose = vi.fn();
    render(<ThreadPanel parent={msg(1)} replies={[]} isOwner onReply={() => undefined} onClose={onClose} mentionables={[{ id: "a", name: "Alpha" }]} />);
    expect(screen.getByTestId("thread-heading")).toHaveFocus();
    const box = screen.getByTestId("thread-composer-input") as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "@Al", selectionStart: 3 } });
    box.setSelectionRange(3, 3);
    fireEvent.keyUp(box, { key: "l" });
    if (screen.queryByTestId("mention-list")) {
      fireEvent.keyDown(box, { key: "Escape" });
      expect(onClose).not.toHaveBeenCalled();
      expect(screen.queryByTestId("mention-list")).toBeNull();
    }
    fireEvent.keyDown(box, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
  it("keeps focus in the reply box after sending with the Send button", () => {
    render(<ThreadPanel parent={msg(1)} replies={[]} isOwner onReply={() => undefined} onClose={() => undefined} />);
    fireEvent.change(screen.getByTestId("thread-composer-input"), { target: { value: "hi" } });
    const send = screen.getByTestId("thread-composer-send");
    send.focus();
    fireEvent.click(send);
    expect(send).toBeDisabled();
    expect(screen.getByTestId("thread-composer-input")).toHaveFocus();
  });
});
