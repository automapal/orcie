// #463: screen readers hear each new agent reply once (sender and text), from a polite region of its own. Not the history
// as it loads, not older pages, not your own posts, not typing. Author: automapal-orcie-fe-3.
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MessagePane, spokenText } from "../../src/MessagePane";
import { TypingIndicator } from "../../src/TypingIndicator";
import type { MessageView } from "../../src/contract";
import { setLocale } from "../../src/i18n";

const msg = (seq: number, extra: Partial<MessageView> = {}): MessageView => ({
  conversationId: "dm", seq, senderId: "echo", senderName: "echo", senderRole: "agent",
  text: `reply ${seq}`, createdAt: "2026-12-18T10:00:00Z", attachments: [], ...extra,
});
const said = () => Array.from(screen.getByTestId("reply-announcer").querySelectorAll("p")).map((p) => p.textContent);
const pane = (messages: MessageView[], historyLoaded = true) => <MessagePane conversationId="dm" messages={messages} isOwner historyLoaded={historyLoaded} />;
afterEach(() => { act(() => setLocale("en")); });

describe("new replies are announced", () => {
  it("only replies after the history arrived, once each, sender and text", () => {
    const { rerender } = render(pane([], false));
    rerender(pane([msg(1), msg(2), msg(3)])); // the history lands: nothing is read
    expect(said()).toEqual([]);
    rerender(pane([msg(1), msg(2), msg(3), msg(4, { text: "**Done**, see [the log](https://x.test/log)." })]));
    expect(said()).toEqual(["echo: Done, see the log."]);
    rerender(pane([msg(1), msg(2), msg(3), msg(4, { text: "**Done**, see [the log](https://x.test/log)." })])); // a re-render: no re-read
    expect(said()).toEqual(["echo: Done, see the log."]);
  });
  it("not older pages, not your own posts, at most 3 of a burst", () => {
    const { rerender } = render(pane([msg(10)]));
    rerender(pane([msg(7), msg(8), msg(9), msg(10)])); // scrolled back: older history
    expect(said()).toEqual([]);
    rerender(pane([msg(7), msg(10), msg(11, { senderRole: "owner", senderName: "You", senderId: "owner" })]));
    expect(said()).toEqual([]);
    rerender(pane([msg(10), msg(11), msg(12), msg(13), msg(14), msg(15)]));
    expect(said()).toEqual(["echo: reply 13", "echo: reply 14", "echo: reply 15"]);
  });
  it("the list itself and typing are not live; the announcer is polite", () => {
    render(pane([msg(1)]));
    expect(screen.getByTestId("message-list")).toHaveAttribute("aria-live", "off");
    expect(screen.getByTestId("reply-announcer")).toHaveAttribute("aria-live", "polite");
    render(<TypingIndicator agentIds={["echo"]} names={{ echo: "echo" }} />);
    expect(screen.getByTestId("typing").closest("[aria-live]:not([aria-live=off])")).toBeNull();
  });
  it("in 简体中文", () => {
    act(() => setLocale("zh-CN"));
    const { rerender } = render(pane([msg(1)]));
    rerender(pane([msg(1), msg(2, { text: "好了" })]));
    expect(said()).toEqual(["echo：好了"]);
  });
  it("spokenText drops markdown and code blocks, and caps the length", () => {
    expect(spokenText("# Title\n\n```\ncode\n```\n`x` and _y_")).toBe("Title x and y");
    expect(spokenText("a".repeat(400))).toHaveLength(300);
  });
});
