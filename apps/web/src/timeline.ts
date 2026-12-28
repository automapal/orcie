// Turns the top-level messages of a conversation into what the list draws (spec 08 section 1.1):
// day headings, the "New" line, and runs of messages by one author that share one header.
import { t } from "./i18n";
import type { MessageView } from "./contract";
import { formatDate } from "./i18n/dates";

/** Two messages by the same author at most this far apart stay in one run. */
export const RUN_WINDOW_MS = 5 * 60 * 1000;

export type TimelineEntry =
  | { readonly kind: "day"; readonly key: string; readonly label: string }
  | { readonly kind: "unread"; readonly key: string }
  | { readonly kind: "post"; readonly key: string; readonly message: MessageView; readonly showHeader: boolean };

function stamp(iso: string): Date | undefined {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

/** The viewer's local calendar day, as y-m-d, so two times can be compared by day. */
export function calendarDay(d: Date): string {
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

/** "Today", "Yesterday", or the weekday and date (with the year when it is not this year). */
export function headingFor(d: Date, now: Date = new Date()): string {
  const today = calendarDay(now);
  const y = new Date(now); y.setDate(now.getDate() - 1);
  const key = calendarDay(d);
  if (key === today) return t("day.today");
  if (key === calendarDay(y)) return t("day.yesterday");
  const opts: Intl.DateTimeFormatOptions = { weekday: "long", month: "long", day: "numeric" };
  if (d.getFullYear() !== now.getFullYear()) opts.year = "numeric";
  return formatDate(d, opts);
}

/** Hours and minutes in the viewer's time zone, for headers and the hover time. */
export function shortTime(iso: string): string {
  const d = stamp(iso);
  return d ? formatDate(d, { hour: "2-digit", minute: "2-digit" }) : "";
}

function joins(prev: MessageView | undefined, next: MessageView): boolean {
  if (!prev) return false;
  if (prev.senderRole === "system" || next.senderRole === "system") return false;
  if (prev.senderId !== next.senderId) return false;
  // C4: every message from another Orcie has senderId "remote", so the id alone can't tell two senders apart.
  if (prev.senderName !== next.senderName || prev.senderRole !== next.senderRole || prev.senderOrg !== next.senderOrg) return false;
  // #1601: a member's own post and their post through a plugin are different lines, so the "via" mark is never hidden in a run.
  if (prev.viaPlugin !== next.viaPlugin) return false;
  const a = stamp(prev.createdAt); const b = stamp(next.createdAt);
  if (!a || !b) return false;
  if (calendarDay(a) !== calendarDay(b)) return false;
  const gap = b.getTime() - a.getTime();
  return gap >= 0 && gap <= RUN_WINDOW_MS;
}

/**
 * Build the entries for `posts` (top-level messages in seq order). `unreadFrom` is the seq of the first unread message,
 * where the "New" line goes; a message after the line always starts a new run.
 */
export function buildTimeline(posts: readonly MessageView[], unreadFrom?: number, now: Date = new Date()): TimelineEntry[] {
  const out: TimelineEntry[] = [];
  let lastDay: string | undefined;
  let prev: MessageView | undefined;
  for (const m of posts) {
    const d = stamp(m.createdAt);
    const day = d ? calendarDay(d) : lastDay;
    let broke = false;
    if (d && day !== lastDay) {
      out.push({ kind: "day", key: `day-${day}`, label: headingFor(d, now) });
      lastDay = day;
      broke = true;
    }
    if (unreadFrom !== undefined && m.seq === unreadFrom) {
      out.push({ kind: "unread", key: "unread" });
      broke = true;
    }
    out.push({ kind: "post", key: `m-${m.seq}`, message: m, showHeader: broke || !joins(prev, m) });
    prev = m;
  }
  return out;
}
