// proto3 JSON leaves an empty optional field out instead of sending null, so a missing value means
// null. This is the one place that turns "missing" into null; nothing past it sees undefined.
import type { ConversationView, MessageView, StreamEvent, ThreadSummary } from "./contract";

export function normalizeConversation(c: ConversationView): ConversationView {
  return { ...c, lastMessageAt: c.lastMessageAt ?? null };
}
const DELIVERIES = ["pending", "delivered", "failed"] as const;
const FAILURES = ["host_unreachable", "room_post_rate", "not_shared", "mirror_ended"] as const;
export function normalizeMessage(m: MessageView): MessageView {
  // D128: delivery decides which line a renumbered post replaces, so only the known values are kept, and a failure only with failed.
  const { delivery: d, deliveryFailure: f, ...rest } = m as MessageView & { delivery?: unknown; deliveryFailure?: unknown };
  const delivery = (DELIVERIES as readonly unknown[]).includes(d) ? (d as MessageView["delivery"]) : undefined;
  const failure = delivery === "failed" && (FAILURES as readonly unknown[]).includes(f) ? (f as MessageView["deliveryFailure"]) : undefined;
  return { ...rest, lastReplyAt: m.lastReplyAt ?? null, attachments: m.attachments ?? [], ...(delivery ? { delivery } : {}), ...(failure ? { deliveryFailure: failure } : {}) };
}
export function normalizeThread(t: ThreadSummary): ThreadSummary {
  return { ...t, lastReplyAt: t.lastReplyAt ?? null };
}
export function normalizeEvent(e: StreamEvent): StreamEvent {
  if (e.type !== "message") return e;
  const base = { ...e, message: normalizeMessage(e.message) };
  return e.thread ? { ...base, thread: normalizeThread(e.thread) } : base;
}
