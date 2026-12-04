import { Composer } from "./Composer";
import { MessageText } from "./MessageText";
import type { MessageView } from "./contract";
import type { Pending } from "./outbox";

// Reply thread in a side panel (spec 08 section 1). A failed refresh keeps the panel open with an
// error notice; the composer stays usable, and the outbox keeps anything the user sent.
export function ThreadPanel({ parent, replies, isOwner, pending = [], error, onReply, onClose, mentionables = [] }: {
  parent: MessageView; replies: readonly MessageView[]; isOwner: boolean; pending?: readonly Pending[];
  error?: string | undefined; onReply: (text: string) => void; onClose: () => void; mentionables?: readonly { id: string; name: string }[];
}) {
  const sorted = [...replies].sort((a, b) => a.seq - b.seq);
  return (
    <aside className="thread" data-testid="thread-panel" aria-label="Thread">
      <header className="thread-header">
        <h2>Thread</h2>
        <button type="button" data-testid="thread-close" onClick={onClose} aria-label="Close thread">Close</button>
      </header>
      {error ? <p data-testid="thread-error" role="alert" className="error">Could not refresh this thread. What you send is still kept.</p> : null}
      <div className="thread-parent" data-testid="thread-parent">
        <span className="author">{parent.senderName}</span>
        <div className="text"><MessageText text={parent.text} /></div>
      </div>
      <ol className="thread-replies">
        {sorted.map((r) => (
          <li key={r.seq} data-testid="thread-reply" data-seq={r.seq} className={`message role-${r.senderRole}`}>
            <header><span className="author">{r.senderName}</span><time dateTime={r.createdAt}>{r.createdAt}</time>{isOwner && r.tainted ? <span className="tainted">tainted</span> : null}</header>
            <div className="text"><MessageText text={r.text} /></div>
          </li>
        ))}
        {pending.map((p) => (
          <li key={p.clientId} data-testid="pending-message" className={`message pending ${p.state}`}>
            <div className="text">{p.text}</div>
            <span className="state">{p.state === "failed" ? "Not sent" : "Sending"}</span>
          </li>
        ))}
      </ol>
      <Composer onSend={onReply} testIdPrefix="thread-composer" mentionables={mentionables} />
    </aside>
  );
}
