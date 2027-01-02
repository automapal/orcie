// #1662 slice 5 [automapal-orcie-fe-3] (docs/design/d1662-chat-channels.md §6.1, §7, §11): a line a chat group sent in through a
// channel shows core's guest label and badge, never just the sender's name, so "Ann (owner)" still reads as a guest. The badge opens
// a note; the owner gets Block this sender and View binding. The bound agent's answer says when it didn't go back to the group. The
// owner's room header names the bound groups with Revoke, which asks once in place. en + zh-CN.
// Fails on main: GuestBadge, RoomChannelsBadge, the post-guest* / post-channel-* / room-channel* testids and the msg.guest.* and
// room.channels.* strings don't exist there.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MessageItem } from "../../src/MessageItem";
import { GuestBadge } from "../../src/GuestBadge";
import { RoomChannelsBadge } from "../../src/RoomChannelsBadge";
import { setLocale } from "../../src/i18n";
import type { MessageView } from "../../src/contract";
import type { RoomChannel } from "../../src/channelBindings";

const B = "a".repeat(32);
const S = "b".repeat(32);
const guestMsg = (over: Record<string, unknown> = {}): MessageView => ({
  seq: 3, conversationId: "r1", senderId: `guest:${B}:${S}`, senderName: "Wei", senderRole: "guest", viaPlugin: "chat-bridge",
  viaPluginName: "Chat bridge", text: "hi from the group", createdAt: "2026-12-13T10:00:00.000Z", attachments: [], tainted: true,
  channel: { bindingId: B, groupLabel: "G1 sales", entryLabel: "Team chat" }, ...over,
} as unknown as MessageView);
const agentMsg = (over: Record<string, unknown> = {}): MessageView => ({
  seq: 4, conversationId: "r1", senderId: "ag_1", senderName: "Helper", senderRole: "agent", text: "answer",
  createdAt: "2026-12-13T10:01:00.000Z", attachments: [], ...over,
} as unknown as MessageView);

afterEach(() => { act(() => setLocale("en")); });

describe("#1662 a guest line", () => {
  it("shows the guest label and badge, not the plain via mark or the tainted mark", () => {
    render(<MessageItem message={guestMsg()} showHeader isOwner focused={false} />);
    expect(screen.getByTestId("post-guest-label")).toHaveTextContent("(guest · Chat bridge · G1 sales)");
    expect(screen.getByTestId("post-guest")).toHaveTextContent("guest");
    expect(screen.queryByTestId("post-via")).toBeNull();
    expect(screen.queryByTestId("post-tainted")).toBeNull();
    expect(document.querySelector(".from-guest")).not.toBeNull();
  });
  it("a sender named 'Ann (owner)' is still a guest, and a name alone never makes one", () => {
    const { unmount } = render(<MessageItem message={guestMsg({ senderName: "Ann (owner)" })} showHeader isOwner focused={false} />);
    expect(document.querySelector(".post-author")).toHaveTextContent("Ann (owner)");
    expect(screen.getByTestId("post-guest-label")).toBeInTheDocument();
    expect(screen.queryByTestId("post-role")).toBeNull();
    expect(screen.getByText(/^Message from Ann \(owner\), a guest via Chat bridge in G1 sales, at /, { ignore: false })).toHaveAttribute("hidden");
    unmount();
    // The guest role with a member id, or a guest id without the role, is not a guest line.
    render(<MessageItem message={guestMsg({ senderId: "p-ann" })} showHeader isOwner focused={false} />);
    expect(screen.queryByTestId("post-guest")).toBeNull();
  });
  it("cuts a long sender name and keeps markup as text", () => {
    render(<MessageItem message={guestMsg({ senderName: "<b>x</b>" + "y".repeat(80) })} showHeader isOwner focused={false} />);
    const a = document.querySelector(".post-author")!;
    expect(Array.from(a.textContent ?? "")).toHaveLength(64);
    expect(a.querySelector("b")).toBeNull();
  });
  it("cuts a long group name to 40 in the label, the badge note and a failed reply, as the room badge does", () => {
    const long = "G".repeat(60);
    const cut = "G".repeat(39) + "…";
    const { unmount } = render(<MessageItem message={guestMsg({ channel: { bindingId: B, groupLabel: long, entryLabel: "Team chat" } })} showHeader isOwner focused={false} />);
    expect(screen.getByTestId("post-guest-label")).toHaveTextContent(`(guest · Chat bridge · ${cut})`);
    fireEvent.click(screen.getByTestId("post-guest"));
    expect(screen.getByTestId("post-guest-binding")).toHaveTextContent(`Connected group: ${cut}`);
    expect(screen.getByTestId("post-guest-binding").textContent).not.toContain(long);
    unmount();
    render(<MessageItem message={agentMsg({ channelReply: { state: "failed", groupLabel: long } })} showHeader isOwner focused={false} />);
    expect(screen.getByTestId("post-channel-reply")).toHaveTextContent(`not delivered to ${cut}`);
    expect(screen.getByTestId("post-channel-reply").textContent).not.toContain(long);
  });
  it("says an unknown group when the line carries none, and marks a removed channel", () => {
    render(<MessageItem message={guestMsg({ channel: { bindingId: B, removed: true } })} showHeader isOwner focused={false} />);
    expect(screen.getByTestId("post-guest-label")).toHaveTextContent("a connected group");
    expect(screen.getByTestId("post-channel-removed")).toHaveTextContent("(channel removed)");
  });
  it("the owner gets Block and View; a member doesn't", async () => {
    const onBlock = vi.fn(async () => {});
    const onView = vi.fn();
    const { unmount } = render(<MessageItem message={guestMsg()} showHeader isOwner focused={false} onBlockGuest={onBlock} onViewBinding={onView} />);
    fireEvent.click(screen.getByTestId("post-guest"));
    fireEvent.click(screen.getByTestId("post-guest-view"));
    expect(onView).toHaveBeenCalledWith(B);
    fireEvent.click(screen.getByTestId("post-guest-block"));
    await waitFor(() => expect(screen.getByTestId("post-guest-blocked")).toBeInTheDocument());
    expect(onBlock).toHaveBeenCalledWith(B, `guest:${B}:${S}`, "Wei");
    unmount();
    render(<MessageItem message={guestMsg()} showHeader isOwner={false} focused={false} />);
    fireEvent.click(screen.getByTestId("post-guest"));
    expect(screen.getByTestId("post-guest-note")).toBeInTheDocument();
    expect(screen.queryByTestId("post-guest-block")).toBeNull();
    expect(screen.queryByTestId("post-guest-view")).toBeNull();
  });
  it("speaks Chinese", () => {
    act(() => setLocale("zh-CN"));
    render(<MessageItem message={guestMsg()} showHeader isOwner focused={false} />);
    expect(screen.getByTestId("post-guest-label")).toHaveTextContent("（访客 · Chat bridge · G1 sales）");
    expect(screen.getByTestId("post-guest")).toHaveTextContent("访客");
  });
});

describe("#1662 the guest badge", () => {
  const props = { guestId: `guest:${B}:${S}`, bindingId: B, senderLabel: "Wei", entryLabel: "Team chat", groupLabel: "G1 sales" };
  it("is a disclosure: aria-expanded, aria-controls while open, Esc closes and focuses the badge", () => {
    render(<GuestBadge {...props} />);
    const badge = screen.getByTestId("post-guest");
    expect(badge).toHaveAttribute("aria-expanded", "false");
    expect(badge).not.toHaveAttribute("aria-controls");
    fireEvent.click(badge);
    const note = screen.getByTestId("post-guest-note");
    expect(badge).toHaveAttribute("aria-expanded", "true");
    expect(badge.getAttribute("aria-controls")).toBe(note.id);
    expect(note).toHaveAttribute("role", "group");
    expect(screen.getByTestId("post-guest-entry")).toHaveTextContent("Channel: Team chat");
    expect(screen.getByTestId("post-guest-binding")).toHaveTextContent("Connected group: G1 sales");
    fireEvent.keyDown(note, { key: "Escape" });
    expect(screen.queryByTestId("post-guest-note")).toBeNull();
    expect(badge).toHaveFocus();
  });
  it("Block is busy once, then says blocked and goes away", async () => {
    let done: () => void = () => {};
    const onBlock = vi.fn(() => new Promise<void>((r) => { done = r; }));
    render(<GuestBadge {...props} onBlock={onBlock} />);
    fireEvent.click(screen.getByTestId("post-guest"));
    const block = screen.getByTestId("post-guest-block");
    fireEvent.click(block);
    fireEvent.click(block);
    expect(onBlock).toHaveBeenCalledTimes(1);
    expect(block).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByTestId("post-guest-status")).toHaveTextContent("Blocking…");
    await act(async () => { done(); });
    expect(screen.queryByTestId("post-guest-block")).toBeNull();
    expect(screen.getByTestId("post-guest-blocked")).toHaveAttribute("role", "status");
    expect(screen.getByTestId("post-guest")).toHaveFocus();
  });
  it("a failed Block says so as an alert and can be tried again", async () => {
    const onBlock = vi.fn().mockRejectedValueOnce(new Error("no")).mockResolvedValueOnce(undefined);
    render(<GuestBadge {...props} onBlock={onBlock} />);
    fireEvent.click(screen.getByTestId("post-guest"));
    fireEvent.click(screen.getByTestId("post-guest-block"));
    expect(await screen.findByTestId("post-guest-error")).toHaveAttribute("role", "alert");
    expect(screen.getByTestId("post-guest-error")).toHaveTextContent("Couldn't block this sender. Try again.");
    fireEvent.click(screen.getByTestId("post-guest-block"));
    await waitFor(() => expect(screen.getByTestId("post-guest-blocked")).toBeInTheDocument());
    expect(onBlock).toHaveBeenCalledTimes(2);
  });
});

describe("#1662 the bound agent's answer that didn't reach the group", () => {
  it("marks a failed reply with the group, or without one", () => {
    const { unmount } = render(<MessageItem message={agentMsg({ channelReply: { state: "failed", groupLabel: "G1 sales" } })} showHeader isOwner focused={false} />);
    expect(screen.getByTestId("post-channel-reply-state")).toHaveAttribute("data-state", "failed");
    expect(screen.getByTestId("post-channel-reply")).toHaveTextContent("not delivered to G1 sales");
    unmount();
    render(<MessageItem message={agentMsg({ channelReply: { state: "failed" } })} showHeader isOwner focused={false} />);
    expect(screen.getByTestId("post-channel-reply")).toHaveTextContent("not delivered to the group");
  });
  it("marks a reply held by the limit, in both languages", () => {
    const { unmount } = render(<MessageItem message={agentMsg({ channelReply: { state: "limited" } })} showHeader isOwner focused={false} />);
    expect(screen.getByTestId("post-channel-reply")).toHaveTextContent("not sent: limit");
    unmount();
    act(() => setLocale("zh-CN"));
    render(<MessageItem message={agentMsg({ channelReply: { state: "limited" } })} showHeader isOwner focused={false} />);
    expect(screen.getByTestId("post-channel-reply")).toHaveTextContent("未发送：已达上限");
  });
  it("an unknown state shows nothing", () => {
    render(<MessageItem message={agentMsg({ channelReply: { state: "sent" } })} showHeader isOwner focused={false} />);
    expect(screen.queryByTestId("post-channel-reply")).toBeNull();
  });
});

describe("#1662 the room's channel badge", () => {
  const ch = (bindingId: string, groupLabel: string, state: RoomChannel["state"] = "on"): RoomChannel =>
    ({ bindingId, pluginId: "chat-bridge", pluginName: "Chat bridge", groupLabel, state, mode: "agent" });
  it("names one group, counts several, and hides revoked ones and an empty list", async () => {
    const { unmount } = render(<RoomChannelsBadge load={async () => [ch("1", "G1 sales"), ch("2", "Old", "revoked")]} onRevoke={vi.fn()} />);
    expect(await screen.findByTestId("room-channel-badge")).toHaveTextContent("Connected to G1 sales via Chat bridge");
    unmount();
    const r2 = render(<RoomChannelsBadge load={async () => [ch("1", "G1 sales"), ch("2", "G2")]} onRevoke={vi.fn()} />);
    expect(await screen.findByTestId("room-channel-badge")).toHaveTextContent("Connected to 2 groups");
    r2.unmount();
    const load = vi.fn(async () => [ch("2", "Old", "revoked")]);
    render(<RoomChannelsBadge load={load} onRevoke={vi.fn()} />);
    await waitFor(() => expect(load).toHaveBeenCalled());
    expect(screen.queryByTestId("room-channels")).toBeNull();
  });
  it("fetches once, not on every render", async () => {
    const load = vi.fn(async () => [ch("1", "G1 sales")]);
    const { rerender } = render(<RoomChannelsBadge load={() => load()} onRevoke={vi.fn()} />);
    await screen.findByTestId("room-channel-badge");
    rerender(<RoomChannelsBadge load={() => load()} onRevoke={vi.fn()} />);
    rerender(<RoomChannelsBadge load={() => load()} onRevoke={vi.fn()} />);
    expect(load).toHaveBeenCalledTimes(1);
  });
  it("Revoke asks in place; Cancel and Esc put focus back on Revoke", async () => {
    render(<RoomChannelsBadge load={async () => [ch("1", "G1 sales")]} onRevoke={vi.fn()} />);
    const badge = await screen.findByTestId("room-channel-badge");
    fireEvent.click(badge);
    expect(badge).toHaveAttribute("aria-expanded", "true");
    expect(badge.getAttribute("aria-controls")).toBe(screen.getByTestId("room-channels-panel").id);
    const row = screen.getByTestId("room-channel");
    expect(within(row).getByTestId("room-channel-revoke")).toHaveAccessibleName("Revoke G1 sales");
    fireEvent.click(within(row).getByTestId("room-channel-revoke"));
    expect(screen.getByTestId("room-channel-revoke-confirm")).toHaveFocus();
    expect(row).toHaveTextContent("Revoke G1 sales? Guests in that group can no longer write to this room.");
    fireEvent.click(screen.getByTestId("room-channel-revoke-cancel"));
    expect(screen.getByTestId("room-channel-revoke")).toHaveFocus();
    fireEvent.click(screen.getByTestId("room-channel-revoke"));
    fireEvent.keyDown(screen.getByTestId("room-channel-revoke-confirm"), { key: "Escape" });
    expect(screen.queryByTestId("room-channel-revoke-confirm")).toBeNull();
    expect(screen.getByTestId("room-channel-revoke")).toHaveFocus();
    fireEvent.keyDown(screen.getByTestId("room-channel-revoke"), { key: "Escape" });
    expect(screen.queryByTestId("room-channels-panel")).toBeNull();
    expect(badge).toHaveFocus();
  });
  it("confirming revokes once, says so, and drops the group", async () => {
    let list = [ch("1", "G1 sales"), ch("2", "G2")];
    const onRevoke = vi.fn(async (id: string) => { list = list.filter((c) => c.bindingId !== id); });
    render(<RoomChannelsBadge load={async () => list} onRevoke={onRevoke} />);
    fireEvent.click(await screen.findByTestId("room-channel-badge"));
    fireEvent.click(within(screen.getAllByTestId("room-channel")[0]!).getByTestId("room-channel-revoke"));
    const yes = screen.getByTestId("room-channel-revoke-confirm");
    fireEvent.click(yes);
    fireEvent.click(yes);
    await waitFor(() => expect(screen.getByTestId("room-channel-status")).toHaveTextContent("Revoked G1 sales."));
    expect(onRevoke).toHaveBeenCalledTimes(1);
    expect(onRevoke).toHaveBeenCalledWith("1");
    expect(screen.getByTestId("room-channel-badge")).toHaveTextContent("Connected to G2 via Chat bridge");
    expect(screen.getByTestId("room-channel-badge")).toHaveFocus();
  });
  it("a failed revoke is an alert and keeps the ask open", async () => {
    render(<RoomChannelsBadge load={async () => [ch("1", "G1 sales")]} onRevoke={vi.fn().mockRejectedValue(new Error("no"))} />);
    fireEvent.click(await screen.findByTestId("room-channel-badge"));
    fireEvent.click(screen.getByTestId("room-channel-revoke"));
    fireEvent.click(screen.getByTestId("room-channel-revoke-confirm"));
    expect(await screen.findByTestId("room-channel-error")).toHaveAttribute("role", "alert");
    expect(screen.getByTestId("room-channel-error")).toHaveTextContent("Couldn't revoke it. Try again.");
    expect(screen.getByTestId("room-channel-revoke-confirm")).toHaveFocus();
  });
  it("speaks Chinese", async () => {
    act(() => setLocale("zh-CN"));
    render(<RoomChannelsBadge load={async () => [ch("1", "G1 sales")]} onRevoke={vi.fn()} />);
    expect(await screen.findByTestId("room-channel-badge")).toHaveTextContent("已通过 Chat bridge 连接到 G1 sales");
  });
});
