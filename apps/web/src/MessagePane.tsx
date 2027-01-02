import type { NoticeAction } from "./noticeActions";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { MessageItem } from "./MessageItem";
import { useT } from "./i18n";
import { senderLabel } from "./senderLabel";
import { unsentReason } from "./unsent";
export { unsentReason } from "./unsent";
import { buildTimeline } from "./timeline";
import type { MessageView } from "./contract";
import type { Pending } from "./outbox";
import type { ActivityEntry } from "./contract";
import { useFocusAfter, type FocusTo } from "./focusAfter";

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
  /** #484: the host Orcie's label in a guest's mirror, for a file we could not get from it. */
  hostOrg?: string | undefined;
  /** A message number from the address: scrolled to and marked on open. */
  highlightSeq?: number | undefined;
  /** Changes each time a search hit asks for the addressed message to be shown and focused, also in the open conversation. */
  focusRequest?: number | undefined;
  /** Seq of the first unread message when the conversation was opened; the "New" line goes before it. */
  newFromSeq?: number | undefined;
  emptyText?: string | undefined;
  onOpenThread?: ((seq: number) => void) | undefined;
  /** Load messages before the oldest one shown. Resolves to how many arrived (0: the start was reached). */
  onLoadOlder?: (() => Promise<number>) | undefined;
  onRetry?: ((clientId: string) => void) | undefined;
  onDiscard?: ((clientId: string) => void) | undefined;
  /** D128, owner only: Retry and Delete on the owner's own post to a shared room that the host hasn't stored. */
  onDeliveryRetry?: ((m: MessageView) => Promise<void>) | undefined;
  onDeliveryDelete?: ((m: MessageView) => Promise<void>) | undefined;
  /** Owner only (L3): tool calls by the seq of the reply they led to. */
  callsByReply?: ReadonlyMap<number, readonly ActivityEntry[]> | undefined;
  /** Owner only: what a failed turn's notice offers (see noticeActions.ts), and agent names for its label. */
  onNoticeAction?: ((a: NoticeAction) => void) | undefined;
  agentName?: ((agentId: string) => string | undefined) | undefined;
  /** GOAL #1659 [automapal-orcie-be]: in a member DM, the agent's name, so a refused post names it. */
  dmAgent?: string | undefined;
  /** #474 slice 2: an agent's provider account label, for a signed-out-account notice. */
  agentAccount?: ((agentId: string) => string | undefined) | undefined;
  /** #229 slice 2: whether a sender is a connected service agent (its replies get the "untrusted reply" mark). */
  connectedSender?: ((senderId: string) => boolean) | undefined;
  /** #1662 §6.1 [automapal-orcie-fe-3], owner only: the guest badge's Block sender and View binding. */
  onBlockGuest?: ((bindingId: string, guestId: string, label: string) => Promise<void>) | undefined;
  onViewBinding?: ((bindingId: string) => void) | undefined;
  /** #1794 slice 5b [automapal-orcie-fe-3]: the owner lets a held guest file in or deletes it. */
  onHeldFile?: ((bindingId: string, fileId: string, action: "let_in" | "delete") => Promise<void>) | undefined;
  /** #463: whether this conversation's history has been read yet. New replies are announced only after it has, so the
   *  history itself is never read out. */
  historyLoaded?: boolean | undefined;
  /** #269: the composer's input (its data-testid), where focus goes once a pending post is sent or deleted. */
  composerTestId?: string | undefined;
}

/**
 * #269 [automapal-orcie-fe-3]: Retry and Delete on an unsent post hide themselves (the post shows "Sending…", then goes), so
 * focus fell to the page. After Retry focus waits for the outcome: the composer once the post is sent, Retry again if it
 * failed again; after Delete, the composer. Used by the pane and the thread panel, which stay mounted while the post goes.
 */
export function usePendingFocus(pending: readonly Pending[], composerTestId: string | undefined, onRetry?: ((id: string) => void) | undefined, onDiscard?: ((id: string) => void) | undefined) {
  const waiting = useRef<string | undefined>(undefined);
  // Declared before useFocusAfter, so its request is acted on in the same commit.
  useEffect(() => {
    const id = waiting.current;
    if (id === undefined) return;
    const p = pending.find((x) => x.clientId === id);
    if (p && p.state !== "failed") return; // still sending
    waiting.current = undefined;
    if (p) focusAfter({ testid: "pending-retry", row: id, rowTestid: "pending-message", rowAttr: "clientId" });
    else if (composerTestId) focusAfter({ testid: composerTestId });
  }, [pending]); // eslint-disable-line react-hooks/exhaustive-deps
  const focusAfter = useFocusAfter();
  return {
    onRetry: onRetry && ((id: string) => { waiting.current = id; onRetry(id); }),
    onDiscard: onDiscard && ((id: string) => { waiting.current = id; onDiscard(id); }),
  };
}

/** #463: a reply as a screen reader hears it: markdown marks dropped, links as their words, capped in length. */
export function spokenText(md: string): string {
  const t = md.replace(/```[\s\S]*?```/g, " ").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_~`#>|]+/g, "").replace(/\s+/g, " ").trim();
  return t.length > 300 ? `${t.slice(0, 299)}…` : t;
}

/** The conversation's message list (spec 08 section 1.1): runs, day headings, the New line, and scroll behaviour. */
export function MessagePane(props: MessagePaneProps) {
  const { conversationId, messages, isOwner, pending = [], highlightSeq, newFromSeq, emptyText, onOpenThread, onLoadOlder, historyLoaded = true, composerTestId } = props;
  const tr = useT();
  const scroller = useRef<HTMLDivElement>(null);
  const posts = useMemo(() => messages.filter((m) => m.parentSeq === undefined), [messages]);
  const entries = useMemo(() => buildTimeline(posts, newFromSeq), [posts, newFromSeq]);
  const [atEnd, setAtEnd] = useState(true);
  const [missed, setMissed] = useState(0);
  const settled = useRef<string | undefined>(undefined); // the conversation whose opening scroll has been done
  const lastSeen = useRef<{ id: string; newest: number; count: number; pending: number }>({ id: "", newest: 0, count: 0, pending: 0 });
  const older = useRef<{ busy: boolean; done: boolean; anchor?: { height: number; top: number } }>({ busy: false, done: false });
  // Lead #375 [automapal-orcie-fe-3]: loading older history, and a failure to, is said in a status that is always there.
  const [olderNote, setOlderNote] = useState<"" | "loading" | "failed">("");
  const { onRetry, onDiscard } = usePendingFocus(pending, composerTestId, props.onRetry, props.onDiscard);
  // #269 [automapal-orcie-fe-3]: a shared-room post's Retry and Delete go with the "Not sent" line. Once one has worked,
  // focus goes to the post (Retry) or the composer (Delete); a refusal keeps focus on the button (see DeliveryState). The
  // pane re-renders by itself afterwards, since the App's update may already have been drawn by then.
  const deliveryFocus = useFocusAfter();
  const [, redraw] = useState(0);
  const afterDelivery = (to: FocusTo | undefined) => { if (to) deliveryFocus(to); redraw((n) => n + 1); };
  const deliveryRetry = props.onDeliveryRetry && (async (m: MessageView) => {
    await props.onDeliveryRetry!(m);
    afterDelivery({ testid: "message", row: String(m.seq), rowTestid: "message", rowAttr: "seq" });
  });
  const deliveryDelete = props.onDeliveryDelete && (async (m: MessageView) => {
    await props.onDeliveryDelete!(m);
    afterDelivery(composerTestId ? { testid: composerTestId } : undefined);
  });

  const newest = posts.length > 0 ? posts[posts.length - 1]!.seq : 0;
  const oldest = posts.length > 0 ? posts[0]!.seq : 0;

  // #463: new agent replies are read out once, by a polite live region of their own: sender and text. The list itself isn't
  // live (it read history as it loaded, older pages as you scrolled back, and every button in a post). What was there once
  // the history arrived is the baseline; only later replies, and at most the last 3 of a burst, are spoken.
  const [said, setSaid] = useState<readonly { seq: number; text: string }[]>([]);
  const heard = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!historyLoaded) return;
    const from = heard.current;
    heard.current = Math.max(newest, from ?? 0);
    if (from === undefined || newest <= from) return;
    const fresh = posts.filter((m) => m.seq > from && m.senderRole === "agent").slice(-3);
    if (fresh.length > 0) setSaid((s) => [...s, ...fresh.map((m) => ({ seq: m.seq, text: tr("pane.said", { name: senderLabel(m), text: spokenText(m.text) }) }))].slice(-3));
  }, [newest, historyLoaded]); // eslint-disable-line react-hooks/exhaustive-deps

  function toEnd() { const el = scroller.current; if (el) el.scrollTop = el.scrollHeight; setAtEnd(true); setMissed(0); }
  function reveal(sel: string, block: ScrollLogicalPosition): boolean {
    const target = scroller.current?.querySelector<HTMLElement>(sel);
    if (!target) return false;
    target.scrollIntoView?.({ block });
    return true;
  }

  // A different conversation: forget the previous one's scroll state.
  useEffect(() => { older.current = { busy: false, done: false }; setMissed(0); setAtEnd(true); setOlderNote(""); }, [conversationId]);

  // Opening scroll: the addressed message, else the New line, else the newest message. Done once per conversation,
  // after its messages are in.
  useLayoutEffect(() => {
    if (settled.current === conversationId || posts.length === 0) return;
    settled.current = conversationId;
    if (highlightSeq !== undefined && reveal(`[data-seq="${highlightSeq}"]`, "center")) return;
    if (newFromSeq !== undefined && reveal(`[data-testid="new-divider"]`, "start")) return;
    toEnd();
  }, [conversationId, posts.length, highlightSeq, newFromSeq]); // eslint-disable-line react-hooks/exhaustive-deps

  // [automapal-orcie-fe] A search hit: show its message and put focus on it, once per request and once the message is in.
  // Focus had fallen to the page (or gone back to the field that opened the switcher), and a hit in the conversation
  // already open was not scrolled to at all (WCAG 2.4.3).
  const focusDone = useRef<number | undefined>(undefined);
  const { focusRequest } = props;
  useLayoutEffect(() => {
    if (focusRequest === undefined || focusDone.current === focusRequest || highlightSeq === undefined) return;
    const row = scroller.current?.querySelector<HTMLElement>(`[data-testid="message"][data-seq="${highlightSeq}"]`);
    if (!row) return;
    focusDone.current = focusRequest;
    row.scrollIntoView?.({ block: "center" });
    row.focus({ preventScroll: true });
  }, [focusRequest, highlightSeq, posts.length]);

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
    o.busy = true; setOlderNote("loading");
    o.anchor = { height: el.scrollHeight, top: el.scrollTop };
    try { const n = await onLoadOlder(); if (n === 0) { o.done = true; o.anchor = undefined; } if (older.current === o) setOlderNote(""); }
    catch { o.anchor = undefined; if (older.current === o) setOlderNote("failed"); }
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
      <p className="sr-only" role="status" data-testid="older-status">{olderNote === "loading" ? tr("pane.loadingOlder") : olderNote === "failed" ? tr("pane.olderFailed") : ""}</p>
      <div className="sr-only" aria-live="polite" data-testid="reply-announcer">{said.map((x) => <p key={x.seq}>{x.text}</p>)}</div>
      <div className="pane-scroll" ref={scroller} onScroll={onScroll} data-testid="message-list" role="log" aria-live="off" aria-label={tr("pane.messages")}>
        {posts.length === 0 && pending.length === 0 && emptyText ? <p className="pane-empty" data-testid="empty-conversation">{emptyText}</p> : null}
        {/* #232 [automapal-orcie-fe-4]: a divider's role is on its span, so every child of the list stays a listitem (axe "list"). */}
        <ol className="pane-items">
          {entries.map((e) => {
            if (e.kind === "day") return <li key={e.key} className="pane-day"><span role="separator" aria-label={e.label}>{e.label}</span></li>;
            if (e.kind === "unread") return <li key={e.key} className="pane-new" data-testid="new-divider"><span role="separator" aria-label={tr("pane.newAria")}>{tr("pane.new")}</span></li>;
            return <MessageItem key={e.key} message={e.message} showHeader={e.showHeader} isOwner={isOwner} focused={e.message.seq === highlightSeq} onOpenThread={onOpenThread} calls={props.callsByReply?.get(e.message.seq)} onDeliveryRetry={deliveryRetry} onDeliveryDelete={deliveryDelete} onNoticeAction={props.onNoticeAction} agentName={props.agentName} agentAccount={props.agentAccount} connectedSender={props.connectedSender} onBlockGuest={props.onBlockGuest} onViewBinding={props.onViewBinding} onHeldFile={props.onHeldFile} ownOrg={props.ownOrg?.(e.message)} hostOrg={props.hostOrg} />;
          })}
          {pending.map((p) => <PendingItem key={p.clientId} p={p} onRetry={onRetry} onDiscard={onDiscard} agent={props.dmAgent} />)}
        </ol>
      </div>
      {/* Lead #375 [automapal-orcie-fe-3]: the count is named in words; the button isn't live (it comes and goes, and the
          reply announcer already reads new replies). */}
      {missed > 0 && !atEnd ? (
        <button type="button" className="pane-jump" data-testid="jump-latest" onClick={toEnd}>
          {tr("pane.jump")} <span className="pane-jump-count">{missed}</span>{" "}<span className="sr-only">{tr("pane.jumpNew", { count: missed })}</span>
        </button>
      ) : null}
    </div>
  );
}

/** A message the viewer sent that the server has not confirmed. A failed one stays until retried or deleted. */
export function PendingItem({ p, onRetry, onDiscard, agent }: { p: Pending; onRetry?: ((id: string) => void) | undefined; onDiscard?: ((id: string) => void) | undefined; agent?: string | undefined }) {
  const tr = useT();
  const failed = p.state === "failed";
  // Lead #375 [automapal-orcie-fe-3]: Retry and Delete are described by why it wasn't sent; "Sending…" is a status.
  const reasonId = useId();
  return (
    <li className={`post post-lead post-outgoing${failed ? " post-unsent" : ""}`} data-testid="pending-message" data-client-id={p.clientId} data-state={p.state}>
      <div className="post-gutter" />
      <div className="post-main">
        <div className="post-body post-plain">{p.text}</div>
        <div className="post-outgoing-state">
          {failed ? (
            <>
              <span role="alert" className="pending-reason" data-testid="pending-reason" id={reasonId}>{unsentReason(p.error, agent) ? tr("pending.notSentWhy", { why: unsentReason(p.error, agent) }) : tr("pending.notSent")}</span>
              {onRetry ? <button type="button" data-testid="pending-retry" aria-describedby={reasonId} onClick={() => onRetry(p.clientId)}>{tr("common.retry")}</button> : null}
              {onDiscard ? <button type="button" data-testid="pending-delete" aria-describedby={reasonId} onClick={() => onDiscard(p.clientId)}>{tr("common.delete")}</button> : null}
            </>
          ) : <span role="status" data-testid="pending-sending">{tr("pending.sending")}</span>}
        </div>
      </div>
    </li>
  );
}
