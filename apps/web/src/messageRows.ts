// Pure helpers for the message list (docs/design/web-ui.md §4): day labels, times, and Slack-style grouping.
import type { MessageView } from "./contract";

const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** "Today", "Yesterday" or a short date, in the viewer's time zone. */
export function dayLabel(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  if (sameDay(d, now)) return "Today";
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (sameDay(d, y)) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}) });
}

/** Clock time, e.g. "14:05" or "2:05 PM", in the viewer's locale. */
export function clock(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

/** "just now", "5m ago", "3h ago", "2d ago". */
export function ago(iso: string, now = Date.now()): string {
  const s = (now - Date.parse(iso)) / 1000;
  if (!Number.isFinite(s)) return "";
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export const GROUP_MS = 5 * 60 * 1000;

export interface Row {
  readonly m: MessageView;
  /** Starts a new author group: shows avatar, name and time. */
  readonly head: boolean;
  /** A day divider goes before this message. */
  readonly day?: string;
}

/**
 * Slack-style rows: consecutive messages by the same sender within five minutes share one header;
 * system notices always stand alone; a day divider goes before the first message of each day.
 */
export function groupRows(messages: readonly MessageView[], now = new Date()): Row[] {
  const rows: Row[] = [];
  let prev: MessageView | undefined;
  let prevDay = "";
  for (const m of messages) {
    const day = dayLabel(m.createdAt, now);
    const newDay = day !== prevDay;
    const head = newDay || !prev || prev.senderId !== m.senderId || m.senderRole === "system" || prev.senderRole === "system"
      || !(Date.parse(m.createdAt) - Date.parse(prev.createdAt) <= GROUP_MS && Date.parse(m.createdAt) >= Date.parse(prev.createdAt));
    rows.push({ m, head, ...(newDay && day ? { day } : {}) });
    prev = m; prevDay = day;
  }
  return rows;
}
