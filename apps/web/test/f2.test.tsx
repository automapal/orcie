// Additions on top of the commander's F2 list (b3343a6): New divider, copy actions, per-conversation empty text.
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MessageList } from "../src/MessageList";
import type { MessageView } from "../src/contract";

const msg = (seq: number, at: string, extra: Partial<MessageView> = {}): MessageView => ({
  conversationId: "r", seq, senderId: "ada", senderName: "ada", senderRole: "agent",
  text: `text ${seq}`, createdAt: at, attachments: [], lastReplyAt: null, ...extra,
});
const at = (min: number) => new Date(Date.now() - (60 - min) * 60000).toISOString();

describe("MessageList additions", () => {
  it("puts a New divider before the first unread message and starts a new header there", () => {
    render(<MessageList messages={[msg(1, at(0)), msg(2, at(1)), msg(3, at(2))]} isOwner newFromSeq={2} />);
    const divider = screen.getByTestId("new-divider");
    expect(divider).toHaveTextContent("New");
    const m2 = screen.getAllByTestId("message").find((e) => e.getAttribute("data-seq") === "2")!;
    expect(m2.className).toContain("head");
    expect(divider.compareDocumentPosition(m2) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
  it("has no New divider without unread messages", () => {
    render(<MessageList messages={[msg(1, at(0))]} isOwner />);
    expect(screen.queryByTestId("new-divider")).toBeNull();
  });
  it("offers copy-text and copy-link actions", () => {
    const write = vi.fn(async (_t: string) => undefined);
    Object.assign(navigator, { clipboard: { writeText: write } });
    render(<MessageList messages={[msg(7, at(0), { text: "copy me" })]} isOwner onOpenThread={() => undefined} />);
    fireEvent.click(screen.getByTestId("copy-text"));
    fireEvent.click(screen.getByTestId("copy-link"));
    expect(write).toHaveBeenCalledWith("copy me");
    expect(write.mock.calls[1]![0]).toMatch(/\/c\/r\/m\/7$/);
  });
  it("uses the conversation's own empty text when given", () => {
    render(<MessageList messages={[]} isOwner emptyText="This is your DM with ada." />);
    expect(screen.getByTestId("message-list")).toHaveTextContent("This is your DM with ada.");
  });
});
