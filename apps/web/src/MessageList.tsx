import { MessageText } from "./MessageText";
import { noticeText } from "./notices";
import type { MessageView } from "./contract";
import type { Pending } from "./outbox";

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
          <summary>Work log</summary>
          <ul>{m.workLog.map((w, i) => <li key={i}>{w.tool ? `${w.tool}: ` : ""}{w.text}</li>)}</ul>
        </details>
      ) : null}
    </>
  );
}

export function MessageList({ messages, isOwner, pending = [] }: { messages: readonly MessageView[]; isOwner: boolean; pending?: readonly Pending[] }) {
  const top = messages.filter((m) => m.parentSeq === undefined);
  return (
    <ol className="messages" data-testid="message-list">
      {top.map((m) => (
        <li key={m.seq} data-testid="message" data-seq={m.seq} className={`message role-${m.senderRole}`}>
          <header>
            <span className="author">{m.senderName}</span>
            <time dateTime={m.createdAt}>{m.createdAt}</time>
            {isOwner && m.tainted ? <span className="tainted">tainted</span> : null}
          </header>
          <Body m={m} isOwner={isOwner} />
          {m.replyCount ? <span className="replies">{m.replyCount} {m.replyCount === 1 ? "reply" : "replies"}</span> : null}
        </li>
      ))}
      {pending.map((p) => (
        <li key={p.clientId} data-testid="pending-message" className={`message pending ${p.state}`}>
          <div className="text">{p.text}</div>
          <span className="state">{p.state === "failed" ? "Not sent" : "Sending"}</span>
        </li>
      ))}
    </ol>
  );
}
