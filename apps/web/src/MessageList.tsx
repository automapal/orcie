import { useLayoutEffect, useRef, useState } from "react";
import { MessageText } from "./MessageText";
import { noticeText } from "./notices";
import { Avatar } from "./Avatar";
import type { MessageView } from "./contract";
import type { Pending } from "./outbox";
import { ago, clock, groupRows } from "./messageRows";
import { formatLocation } from "./routes";

function copy(text: string) {
  void navigator.clipboard?.writeText(text).catch(() => undefined);
}
const linkTo = (m: MessageView) => `${window.location.origin}${formatLocation({ kind: "conversation", id: m.conversationId, seq: m.seq })}`;

// Only a same-origin path under the API prefix becomes a link; the server already enforces this,
// and this keeps a bad value from sending the browser anywhere else.
function isApiPath(url: string): boolean {
  return /^\/api\/[A-Za-z0-9_\-/]+$/.test(url) && !url.includes("//") && !url.includes("..");
}

function Attachments({ items }: { items: MessageView["attachments"] }) {
  if (!items || items.length === 0) return null;
  return (
    <ul className="attachments">
      {items.map((a, i) => (
        <li key={i}>{isApiPath(a.url) ? <a href={a.url} download>{a.name}</a> : <span>{a.name}</span>}</li>
      ))}
    </ul>
  );
}

function Body({ m, isOwner }: { m: MessageView; isOwner: boolean }) {
  if (m.senderRole === "system") return <p className="notice">{noticeText(m.noticeCode)}</p>;
  return (
    <>
      <div className="text"><MessageText text={m.text} /></div>
      <Attachments items={m.attachments} />
      {isOwner && m.workLog && m.workLog.length > 0 ? (
        <details className="worklog">
          <summary>Work log · {m.workLog.filter((w) => w.tool).length} tool call{m.workLog.filter((w) => w.tool).length === 1 ? "" : "s"}</summary>
          <ul>{m.workLog.map((w, i) => <li key={i}>{w.tool ? <code>{w.tool}</code> : null}{w.tool ? " " : ""}{w.text}</li>)}</ul>
        </details>
      ) : null}
    </>
  );
}

const roleChip = (r: MessageView["senderRole"]) => (r === "agent" ? "Agent" : r === "system" ? "System" : r === "owner" ? "" : "Member");

export function MessageList({ messages, isOwner, pending = [], highlightSeq, onOpenThread, newFromSeq, emptyText }: { messages: readonly MessageView[]; isOwner: boolean; pending?: readonly Pending[]; highlightSeq?: number | undefined; onOpenThread?: (seq: number) => void; newFromSeq?: number | undefined; emptyText?: string | undefined }) {
  const top = messages.filter((m) => m.parentSeq === undefined);
  // A "New" divider goes before the first message that was unread when the conversation opened, and starts a new header.
  const rows = groupRows(top).map((r) => (r.m.seq === newFromSeq ? { ...r, head: true, isNew: true } : { ...r, isNew: false }));
  const ref = useRef<HTMLOListElement>(null);
  const atBottom = useRef(true);
  const [behind, setBehind] = useState(0);
  const lastSeq = top.at(-1)?.seq ?? 0;
  const seen = useRef(lastSeq);

  // Stay pinned to the bottom while the reader is there; otherwise count what arrived below.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || highlightSeq !== undefined) return;
    if (atBottom.current) { el.scrollTop = el.scrollHeight; seen.current = lastSeq; setBehind(0); }
    else setBehind(top.filter((m) => m.seq > seen.current).length);
  }, [lastSeq, pending.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const onScroll = () => {
    const el = ref.current; if (!el) return;
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    if (atBottom.current) { seen.current = lastSeq; setBehind(0); }
  };
  const jump = () => { const el = ref.current; if (!el) return; el.scrollTop = el.scrollHeight; atBottom.current = true; seen.current = lastSeq; setBehind(0); };

  return (
    <div className="messages-wrap">
      <ol className="messages" data-testid="message-list" ref={ref} onScroll={onScroll}>
        {top.length === 0 && pending.length === 0 ? <li className="empty-conv">{emptyText ?? "No messages yet. Say hello."}</li> : null}
        {rows.map(({ m, head, day, isNew }) => (
          <li key={m.seq} className="row">
            {day ? <div className="day" role="separator"><span>{day}</span></div> : null}
            {isNew ? <div className="day new" data-testid="new-divider" role="separator"><span>New</span></div> : null}
            <div data-testid="message" data-seq={m.seq} data-highlighted={m.seq === highlightSeq ? "true" : undefined}
              className={`message role-${m.senderRole}${head ? " head" : " cont"}${m.seq === highlightSeq ? " highlighted" : ""}`}
              ref={m.seq === highlightSeq ? (el) => el?.scrollIntoView?.({ block: "center" }) : undefined}>
              <div className="gutter">{head ? <Avatar name={m.senderName} size="md" /> : <time className="hover-time" dateTime={m.createdAt}>{clock(m.createdAt)}</time>}</div>
              <div className="content">
                {head ? (
                  <header>
                    <span className="author">{m.senderName}</span>
                    {roleChip(m.senderRole) ? <span className={`chip ${m.senderRole}`}>{roleChip(m.senderRole)}</span> : null}
                    <time dateTime={m.createdAt} title={m.createdAt}>{clock(m.createdAt)}</time>
                    {isOwner && m.tainted ? <span className="tainted">tainted</span> : null}
                  </header>
                ) : isOwner && m.tainted ? <span className="tainted">tainted</span> : null}
                <Body m={m} isOwner={isOwner} />
                {onOpenThread && m.senderRole !== "system" && m.replyCount ? (
                  <button type="button" className="replies" data-testid="open-thread" onClick={() => onOpenThread(m.seq)}>
                    {m.replyCount} {m.replyCount === 1 ? "reply" : "replies"}{m.lastReplyAt ? <span className="last"> · last reply {ago(m.lastReplyAt)}</span> : null}
                  </button>
                ) : !onOpenThread && m.replyCount ? <span className="replies">{m.replyCount} {m.replyCount === 1 ? "reply" : "replies"}</span> : null}
                {m.senderRole !== "system" ? (
                  <div className="actions">
                    {onOpenThread && !m.replyCount ? <button type="button" className="act reply" data-testid="open-thread" onClick={() => onOpenThread(m.seq)}>Reply</button> : null}
                    <button type="button" className="act copy" data-testid="copy-text" onClick={() => copy(m.text)}>Copy text</button>
                    <button type="button" className="act copy" data-testid="copy-link" onClick={() => copy(linkTo(m))}>Copy link</button>
                  </div>
                ) : null}
              </div>
            </div>
          </li>
        ))}
        {pending.map((p) => (
          <li key={p.clientId} className="row">
            <div data-testid="pending-message" className={`message pending cont ${p.state}`}>
              <div className="gutter" />
              <div className="content"><div className="text">{p.text}</div><span className="state">{p.state === "failed" ? "Not sent" : "Sending…"}</span></div>
            </div>
          </li>
        ))}
      </ol>
      {behind > 0 ? <button type="button" className="jump" data-testid="jump-latest" onClick={jump}>↓ {behind} new message{behind === 1 ? "" : "s"}</button> : null}
    </div>
  );
}
