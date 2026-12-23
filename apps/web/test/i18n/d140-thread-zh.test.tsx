// #189 (D140): the reply thread panel in 简体中文, with the English unchanged. The CONVERTED guard (d140-i18n) covers
// ThreadPanel, so a word going back to hard-coded English fails there. [automapal-orcie-fe-4]
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ThreadPanel } from "../../src/ThreadPanel";
import { setLocale } from "../../src/i18n";
import type { MessageView } from "../../src/contract";

const msg = (seq: number, extra: Partial<MessageView> = {}): MessageView => ({
  conversationId: "r", seq, senderId: "p1", senderName: "Ann", senderRole: "member",
  text: `text ${seq}`, createdAt: "2026-12-03T10:00:00Z", attachments: [], lastReplyAt: null, ...extra,
});
const noop = () => undefined;

afterEach(() => act(() => setLocale("en")));

describe("#189 ThreadPanel", () => {
  it("English: the words are unchanged", () => {
    render(<ThreadPanel parent={msg(1)} replies={[msg(2, { parentSeq: 1, tainted: true } as Partial<MessageView>)]} isOwner error="x" onReply={noop} onClose={noop} />);
    expect(screen.getByTestId("thread-panel")).toHaveAttribute("aria-label", "Thread");
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("Thread");
    expect(screen.getByTestId("thread-close")).toHaveTextContent("Close");
    expect(screen.getByTestId("thread-close")).toHaveAttribute("aria-label", "Close thread");
    expect(screen.getByTestId("thread-error")).toHaveTextContent("Could not refresh this thread. What you send is still kept.");
    expect(screen.getByTestId("thread-reply").querySelector(".tainted")).toHaveTextContent("tainted");
  });
  it("English: the members' read-only note is unchanged", () => {
    render(<ThreadPanel parent={msg(1)} replies={[]} isOwner={false} onReply={noop} onClose={noop} />);
    expect(screen.getByTestId("thread-read-only")).toHaveTextContent("Members read threads here. Posting in a thread is for the owner.");
  });
  it("zh-CN: the heading, close, error, tainted mark and read-only note are in Chinese", () => {
    act(() => setLocale("zh-CN"));
    const { unmount } = render(<ThreadPanel parent={msg(1)} replies={[msg(2, { parentSeq: 1, tainted: true } as Partial<MessageView>)]} isOwner error="x" onReply={noop} onClose={noop} />);
    expect(screen.getByTestId("thread-panel")).toHaveAttribute("aria-label", "话题");
    expect(screen.getByRole("heading", { level: 2 })).toHaveTextContent("话题");
    expect(screen.getByTestId("thread-close")).toHaveTextContent("关闭");
    expect(screen.getByTestId("thread-close")).toHaveAttribute("aria-label", "关闭话题");
    expect(screen.getByTestId("thread-error")).toHaveTextContent("无法刷新这个话题。你发送的内容仍会保留。");
    expect(screen.getByTestId("thread-reply").querySelector(".tainted")).toHaveTextContent("读过外部内容");
    unmount();
    render(<ThreadPanel parent={msg(1)} replies={[]} isOwner={false} onReply={noop} onClose={noop} />);
    expect(screen.getByTestId("thread-read-only")).toHaveTextContent("只有所有者可以在话题中发言。");
  });
});
