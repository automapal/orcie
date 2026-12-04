// Message list, step F2 (docs/design/web-ui.md §4): grouping, day dividers, empty state.
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MessageList } from "../src/MessageList";
import type { MessageView } from "../src/contract";
import { ago, dayLabel, groupRows } from "../src/messageRows";

const msg = (seq: number, at: string, extra: Partial<MessageView> = {}): MessageView => ({
  conversationId: "r", seq, senderId: "ann", senderName: "Ann", senderRole: "agent", text: `t${seq}`, createdAt: at, attachments: [], ...extra,
});

describe("message rows", () => {
  it("labels days and ages", () => {
    const now = new Date("2026-12-03T12:00:00");
    expect(dayLabel("2026-12-03T08:00:00", now)).toBe("Today");
    expect(dayLabel("2026-12-02T23:00:00", now)).toBe("Yesterday");
    expect(dayLabel("not a date", now)).toBe("");
    expect(ago(new Date(Date.now() - 5 * 60_000).toISOString())).toBe("5m ago");
  });
  it("groups consecutive messages by one sender within five minutes, and starts a group on a new day", () => {
    const now = new Date("2026-12-03T12:00:00");
    const rows = groupRows([
      msg(1, "2026-12-02T10:00:00"),
      msg(2, "2026-12-03T10:00:00"),
      msg(3, "2026-12-03T10:04:00"),
      msg(4, "2026-12-03T10:10:00"),
      msg(5, "2026-12-03T10:11:00", { senderId: "bo", senderName: "Bo" }),
      msg(6, "2026-12-03T10:11:30", { senderId: "bo", senderRole: "system" }),
    ], now);
    expect(rows.map((r) => r.head)).toEqual([true, true, false, true, true, true]);
    expect(rows.map((r) => r.day ?? "")).toEqual(["Yesterday", "Today", "", "", "", ""]);
  });
});

describe("message list", () => {
  it("shows one header per group and keeps every message addressable", () => {
    const at = new Date().toISOString();
    render(<MessageList messages={[msg(1, at), msg(2, at), msg(3, at, { senderId: "bo", senderName: "Bo" })]} isOwner />);
    const items = screen.getAllByTestId("message");
    expect(items).toHaveLength(3);
    expect(items.map((i) => i.querySelector(".author")?.textContent ?? null)).toEqual(["Ann", null, "Bo"]);
    expect(screen.getByRole("separator")).toHaveTextContent("Today");
  });
  it("says when a conversation is empty", () => {
    render(<MessageList messages={[]} isOwner />);
    expect(screen.getByTestId("message-list")).toHaveTextContent("No messages yet");
  });
});

