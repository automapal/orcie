// proto3 JSON leaves an empty optional field out instead of sending null, so a missing value means
// null. This is the one place that turns "missing" into null; nothing past it sees undefined.
import type { ConversationView, MessageView, StreamEvent, ThreadSummary } from "./contract";

export function normalizeConversation(c: ConversationView): ConversationView {
  return { ...c, lastMessageAt: c.lastMessageAt ?? null };
}
export function normalizeMessage(m: MessageView): MessageView {
  return { ...m, lastReplyAt: m.lastReplyAt ?? null, attachments: m.attachments ?? [] };
}
export function normalizeThread(t: ThreadSummary): ThreadSummary {
  return { ...t, lastReplyAt: t.lastReplyAt ?? null };
}
export function normalizeEvent(e: StreamEvent): StreamEvent {
  if (e.type !== "message") return e;
  const base = { ...e, message: normalizeMessage(e.message) };
  return e.thread ? { ...base, thread: normalizeThread(e.thread) } : base;
}
