// [automapal-orcie-fe] Search results a11y: opening a message hit from the quick switcher puts focus on that message and
// scrolls to it, once the message is in, and again for a later hit in the conversation already open. Before, focus fell
// to the page (or back to the field that opened the switcher), and a hit in the open conversation wasn't scrolled to.
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MessagePane } from "../../src/MessagePane";
import type { MessageView } from "../../src/contract";

const msg = (seq: number): MessageView => ({
  conversationId: "dm", seq, senderId: "echo", senderName: "echo", senderRole: "agent",
  text: `reply ${seq}`, createdAt: "2026-12-18T10:00:00Z", attachments: [],
});
const row = (seq: number) => screen.getAllByTestId("message").find((e) => e.getAttribute("data-seq") === String(seq))!;
const pane = (messages: MessageView[], highlightSeq?: number, focusRequest?: number) =>
  <MessagePane conversationId="dm" messages={messages} isOwner highlightSeq={highlightSeq} focusRequest={focusRequest} />;

describe("a search hit's message gets focus", () => {
  it("once its message has arrived, scrolled into view", () => {
    const into = vi.fn();
    Element.prototype.scrollIntoView = into;
    const { rerender } = render(pane([], 2, 1));
    rerender(pane([msg(1), msg(2), msg(3)], 2, 1));
    expect(document.activeElement).toBe(row(2));
    expect(row(2)).toHaveAttribute("data-highlighted", "true");
    expect(into).toHaveBeenCalled();
  });
  it("again for a second hit in the open conversation, not on a mere re-render", () => {
    const { rerender } = render(pane([msg(1), msg(2), msg(3)], 3, 1));
    expect(document.activeElement).toBe(row(3));
    row(1).focus();
    rerender(pane([msg(1), msg(2), msg(3), msg(4)], 3, 1)); // a new reply: focus stays where the user put it
    expect(document.activeElement).toBe(row(1));
    rerender(pane([msg(1), msg(2), msg(3), msg(4)], 2, 2));
    expect(document.activeElement).toBe(row(2));
  });
  it("not without a request (an address opened by link or reload)", () => {
    render(pane([msg(1), msg(2)], 2));
    expect(document.activeElement).not.toBe(row(2));
  });
});
