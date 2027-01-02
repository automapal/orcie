// Q202 [automapal-orcie-fe-2]: a removed person (Q187) comes from the server as `senderCode: "removed_person"` (and a member
// DM's `member.code`) with the English "Removed person" beside it; the web names them in its own language, en and zh-CN.
// A person who is still here keeps the name the server sent, even one that reads "Removed person".
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MessageItem } from "../../src/MessageItem";
import { ThreadPanel } from "../../src/ThreadPanel";
import { memberLabelOf, senderLabel } from "../../src/senderLabel";
import { setLocale } from "../../src/i18n";
import type { MessageView } from "../../src/contract";

const msg = (seq: number, over: Partial<MessageView> = {}): MessageView => ({
  conversationId: "r1", seq, senderId: "p_abcdefghijkl", senderName: "Removed person", senderCode: "removed_person", senderRole: "member",
  text: `line ${seq}`, createdAt: "2026-12-20T10:00:00.000Z", attachments: [], lastReplyAt: null, ...over,
} as MessageView);
const noop = () => undefined;

afterEach(() => { act(() => setLocale("en")); localStorage.clear(); });

describe("Q202 removed person", () => {
  it("English: the message author and the thread read \"Removed person\"", () => {
    const { unmount } = render(<MessageItem message={msg(1)} showHeader isOwner focused={false} />);
    expect(document.querySelector(".post-author")).toHaveTextContent("Removed person");
    unmount();
    render(<ThreadPanel parent={msg(1)} replies={[msg(2, { parentSeq: 1 } as Partial<MessageView>)]} isOwner onReply={noop} onClose={noop} />);
    expect(screen.getByTestId("thread-parent")).toHaveAttribute("aria-label", expect.stringContaining("Removed person"));
    expect(screen.getByTestId("thread-reply").querySelector(".author")).toHaveTextContent("Removed person");
  });

  it("zh-CN: the same lines read 已移除的成员, and the English words are gone", () => {
    act(() => setLocale("zh-CN"));
    const { unmount } = render(<MessageItem message={msg(1)} showHeader isOwner focused={false} />);
    expect(document.querySelector(".post-author")).toHaveTextContent("已移除的成员");
    expect(document.body).not.toHaveTextContent("Removed person");
    unmount();
    render(<ThreadPanel parent={msg(1)} replies={[msg(2, { parentSeq: 1 } as Partial<MessageView>)]} isOwner onReply={noop} onClose={noop} />);
    expect(screen.getByTestId("thread-parent").querySelector(".author")).toHaveTextContent("已移除的成员");
    expect(screen.getByTestId("thread-reply").querySelector(".author")).toHaveTextContent("已移除的成员");
    expect(document.body).not.toHaveTextContent("Removed person");
  });

  it("the words follow a language change, and a sender without the code keeps their own name", () => {
    render(<MessageItem message={msg(1)} showHeader isOwner focused={false} />);
    expect(document.querySelector(".post-author")).toHaveTextContent("Removed person");
    act(() => setLocale("zh-CN"));
    expect(document.querySelector(".post-author")).toHaveTextContent("已移除的成员");
    expect(senderLabel({ senderName: "Removed person" })).toBe("Removed person"); // a person who chose that name is not translated
    expect(senderLabel({ senderName: "Ada" })).toBe("Ada");
  });

  it("a member DM's person: the code is translated in both languages, a name stays as sent", () => {
    const gone = { name: "Removed person", code: "removed_person" };
    expect(memberLabelOf(gone)).toBe("Removed person");
    expect(memberLabelOf({ name: "Mia" })).toBe("Mia");
    expect(memberLabelOf(undefined)).toBeUndefined();
    act(() => setLocale("zh-CN"));
    expect(memberLabelOf(gone)).toBe("已移除的成员");
    expect(memberLabelOf({ name: "Mia" })).toBe("Mia");
    expect(memberLabelOf({ name: "Removed person", code: "something_new" })).toBe("Removed person"); // an unknown code falls back to the English
  });
});
