// Q202 [automapal-orcie-fe-2]: a removed person (Q187) comes from the server as `senderCode: "removed_person"` (and a member
// DM's `member.code`) with the English "Removed person" beside it; the web names them in its own language, en and zh-CN.
// A person who is still here keeps the name the server sent, even one that reads "Removed person".
import { act, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { MessageItem } from "../../src/MessageItem";
import { ThreadPanel } from "../../src/ThreadPanel";
import { Sidebar } from "../../src/Sidebar";
import { Api } from "../../src/api";
import { memberLabelOf, senderLabel } from "../../src/senderLabel";
import { setLocale } from "../../src/i18n";
import type { ConversationView, MessageView } from "../../src/contract";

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

  // Follow-ups [automapal-orcie-fe-2] (lead #9625, #9572): search hits carry the code too, and the sidebar's member-DM tag
  // translates it.
  it("a search hit from a removed person keeps its code through the Api and reads in this language", async () => {
    const f = (async () => new Response(JSON.stringify({ results: [
      { conversationId: "r1", seq: 3, senderId: "p_abcdefghijkl", senderName: "Removed person", senderCode: "removed_person", snippet: "hello there", marks: [[0, 5]], createdAt: "2026-12-20T10:00:00.000Z" },
      { conversationId: "r1", seq: 4, senderId: "owner", senderName: "Ann", snippet: "hello back", marks: [], createdAt: "2026-12-20T10:01:00.000Z" },
    ] }), { status: 200, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;
    const hits = await new Api({ fetch: f }).searchMessages("hello");
    expect(hits.map(senderLabel)).toEqual(["Removed person", "Ann"]);
    act(() => setLocale("zh-CN"));
    expect(hits.map(senderLabel)).toEqual(["已移除的成员", "Ann"]);
  });

  it("the sidebar names a removed member's DM in this language", () => {
    const conv = { id: "dm-a1-m-x", kind: "member-dm", title: "Alvin", unread: 0, member: { name: "Removed person", code: "removed_person" } } as unknown as ConversationView;
    const { unmount } = render(<Sidebar conversations={[conv]} selectedId={undefined} onSelect={noop} />);
    expect(within(screen.getByTestId("section-member-chats")).getByTestId("member-dm-tag")).toHaveTextContent("Removed person");
    unmount();
    act(() => setLocale("zh-CN"));
    render(<Sidebar conversations={[conv]} selectedId={undefined} onSelect={noop} />);
    expect(within(screen.getByTestId("section-member-chats")).getByTestId("member-dm-tag")).toHaveTextContent("已移除的成员");
    expect(screen.getByTestId("section-member-chats")).not.toHaveTextContent("Removed person");
  });
});
