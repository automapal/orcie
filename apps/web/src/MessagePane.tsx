import type { NoticeAction } from "./noticeActions";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { MessageItem } from "./MessageItem";
import { buildTimeline } from "./timeline";
import type { MessageView } from "./contract";
import type { Pending } from "./outbox";
import type { ActivityEntry } from "./contract";

/** How close to the end (px) still counts as "at the newest message". */
const NEAR_END_PX = 48;
/** How close to the start (px) asks for older history. */
const NEAR_START_PX = 64;

export interface MessagePaneProps {
  conversationId: string;
  messages: readonly MessageView[];
  isOwner: boolean;
  pending?: readonly Pending[];
  /** D111: the label to show beside one of our own agents' posts (only in a room with a name clash). */
  ownOrg?: ((m: MessageView) => string | undefined) | undefined;
  /** A message number from the address: scrolled to and marked on open. */
  highlightSeq?: number | undefined;
  /** Seq of the first unread message when the conversation was opened; the "New" line goes before it. */
  newFromSeq?: number | undefined;
  emptyText?: string | undefined;
  onOpenThread?: ((seq: number) => void) | undefined;
  /** Load messages before the oldest one shown. Resolves to how many arrived (0: the start was reached). */
  onLoadOlder?: (() => Promise<number>) | undefined;
  onRetry?: ((clientId: string) => void) | undefined;
  onDiscard?: ((clientId: string) => void) | undefined;
  /** Owner only (L3): tool calls by the seq of the reply they led to. */
  callsByReply?: ReadonlyMap<number, readonly ActivityEntry[]> | undefined;
  /** Owner only: what a failed turn's notice offers (see noticeActions.ts), and agent names for its label. */
  onNoticeAction?: ((a: NoticeAction) => void) | undefined;
  agentName?: ((agentId: string) => string | undefined) | undefined;
}

/** The conversation's message list (spec 08 section 1.1): runs, day headings, the New line, and scroll behaviour. */
export function MessagePane(props: MessagePaneProps) {
  const { conversationId, messages, isOwner, pending = [], highlightSeq, newFromSeq, emptyText, onOpenThread, onLoadOlder, onRetry, onDiscard } = props;
  const scroller = useRef<HTMLDivElement>(null);
  const posts = useMemo(() => messages.filter((m) => m.parentSeq === undefined), [messages]);
  const entries = useMemo(() => buildTimeline(posts, newFromSeq), [posts, newFromSeq]);
  const [atEnd, setAtEnd] = useState(true);
  const [missed, setMissed] = useState(0);
  const settled = useRef<string | undefined>(undefined); // the conversation whose opening scroll has been done
  const lastSeen = useRef<{ id: string; newest: number; count: number; pending: number }>({ id: "", newest: 0, count: 0, pending: 0 });
  const older = useRef<{ busy: boolean; done: boolean; anchor?: { height: number; top: number } }>({ busy: false, done: false });

  const newest = posts.length > 0 ? posts[posts.length - 1]!.seq : 0;
  const oldest = posts.length > 0 ? posts[0]!.seq : 0;

  function toEnd() { const el = scroller.current; if (el) el.scrollTop = el.scrollHeight; setAtEnd(true); setMissed(0); }
  function reveal(sel: string, block: ScrollLogicalPosition): boolean {
    const target = scroller.current?.querySelector<HTMLElement>(sel);
    if (!target) return false;
    target.scrollIntoView?.({ block });
    return true;
  }

  // A different conversation: forget the previous one's scroll state.
  useEffect(() => { older.current = { busy: false, done: false }; setMissed(0); setAtEnd(true); }, [conversationId]);

  // Opening scroll: the addressed message, else the New line, else the newest message. Done once per conversation,
  // after its messages are in.
  useLayoutEffect(() => {
    if (settled.current === conversationId || posts.length === 0) return;
    settled.current = conversationId;
    if (highlightSeq !== undefined && reveal(`[data-seq="${highlightSeq}"]`, "center")) return;
    if (newFromSeq !== undefined && reveal(`[data-testid="new-divider"]`, "start")) return;
    toEnd();
  }, [conversationId, posts.length, highlightSeq, newFromSeq]); // eslint-disable-line react-hooks/exhaustive-deps

  // New messages at the end: follow when at the end, otherwise count them and leave the view alone. The viewer's own
  // sends always bring the view to the end.
  useLayoutEffect(() => {
    const prev = lastSeen.current;
    lastSeen.current = { id: conversationId, newest, count: posts.length, pending: pending.length };
    if (prev.id !== conversationId) return;
    if (pending.length > prev.pending) { toEnd(); return; }
    if (newest > prev.newest && posts.length > prev.count) {
      if (atEnd) toEnd();
      else setMissed((n) => n + posts.filter((m) => m.seq > prev.newest).length);
    }
  }, [conversationId, newest, posts.length, pending.length]); // eslint-disable-line react-hooks/exhaustive-deps

  // Older history arrived at the top: keep what was on screen where it was.
  useLayoutEffect(() => {
    const el = scroller.current; const a = older.current.anchor;
    if (!el || !a) return;
    el.scrollTop = el.scrollHeight - a.height + a.top;
    older.current.anchor = undefined;
  }, [oldest]);

  async function fetchOlder() {
    const el = scroller.current; const o = older.current;
    if (!el || !onLoadOlder || o.busy || o.done) return;
    o.busy = true;
    o.anchor = { height: el.scrollHeight, top: el.scrollTop };
    try { const n = await onLoadOlder(); if (n === 0) { o.done = true; o.anchor = undefined; } }
    catch { o.anchor = undefined; }
    finally { o.busy = false; }
  }
  function onScroll() {
    const el = scroller.current; if (!el) return;
    const end = el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR_END_PX;
    setAtEnd(end);
    if (end) setMissed(0);
    if (el.scrollTop <= NEAR_START_PX && settled.current === conversationId) void fetchOlder();
  }

  return (
    <div className="pane">
      <div className="pane-scroll" ref={scroller} onScroll={onScroll} data-testid="message-list" role="log" aria-live="polite" aria-relevant="additions" aria-label="Messages">
        {posts.length === 0 && pending.length === 0 && emptyText ? <p className="pane-empty" data-testid="empty-conversation">{emptyText}</p> : null}
        <ol className="pane-items">
          {entries.map((e) => {
            if (e.kind === "day") return <li key={e.key} className="pane-day" role="separator" aria-label={e.label}><span>{e.label}</span></li>;
            if (e.kind === "unread") return <li key={e.key} className="pane-new" data-testid="new-divider" role="separator" aria-label="New messages"><span>New</span></li>;
            return <MessageItem key={e.key} message={e.message} showHeader={e.showHeader} isOwner={isOwner} focused={e.message.seq === highlightSeq} onOpenThread={onOpenThread} calls={props.callsByReply?.get(e.message.seq)} onNoticeAction={props.onNoticeAction} agentName={props.agentName} ownOrg={props.ownOrg?.(e.message)} />;
          })}
          {pending.map((p) => <PendingItem key={p.clientId} p={p} onRetry={onRetry} onDiscard={onDiscard} />)}
        </ol>
      </div>
      {missed > 0 && !atEnd ? (
        <button type="button" className="pane-jump" data-testid="jump-latest" onClick={toEnd} aria-live="polite">
          Jump to latest <span className="pane-jump-count">{missed}</span>
        </button>
      ) : null}
    </div>
  );
}

/** Why a send was refused, in words. The code is the server's stable one; anything else just says it wasn't sent. */
export function unsentReason(error?: string): string {
  switch (error) {
    case "cannot_send": return "The owner hasn't let you post here.";
    case "rate_limited": case "http_429": return "Too many messages. Wait a moment, then retry.";
    case "mirror_ended": return "This shared room has ended.";
    case "mirror_read_only": return "The host's Orcie doesn't take posts from you yet.";
    case "room_post_rate": return "Too many messages to this shared room. Wait a minute, then retry.";
    case "host_unreachable": case "peer_unreachable": return "The host's Orcie couldn't be reached. Retry when it's back.";
    case "mirror_text_only": return "A shared room takes text only.";
    case "not_shared": return "The host no longer shares this room with your Orcie.";
    case "archived": case "http_409": return "This room is archived.";
    case "http_403": return "You can't post here.";
    default: return "";
  }
}

/** A message the viewer sent that the server has not confirmed. A failed one stays until retried or deleted. */
export function PendingItem({ p, onRetry, onDiscard }: { p: Pending; onRetry?: ((id: string) => void) | undefined; onDiscard?: ((id: string) => void) | undefined }) {
  const failed = p.state === "failed";
  return (
    <li className={`post post-lead post-outgoing${failed ? " post-unsent" : ""}`} data-testid="pending-message" data-state={p.state}>
      <div className="post-gutter" />
      <div className="post-main">
        <div className="post-body post-plain">{p.text}</div>
        <div className="post-outgoing-state">
          {failed ? (
            <>
              <span role="alert" className="pending-reason" data-testid="pending-reason">{unsentReason(p.error) ? `Not sent. ${unsentReason(p.error)}` : "Not sent."}</span>
              {onRetry ? <button type="button" data-testid="pending-retry" onClick={() => onRetry(p.clientId)}>Retry</button> : null}
              {onDiscard ? <button type="button" data-testid="pending-delete" onClick={() => onDiscard(p.clientId)}>Delete</button> : null}
            </>
          ) : <span>Sending…</span>}
        </div>
      </div>
    </li>
  );
}
