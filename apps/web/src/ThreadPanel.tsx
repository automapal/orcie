import { MessageBox } from "./MessageBox";
import { PendingItem } from "./MessagePane";
import { MessageText } from "./MessageText";
import { shortTime } from "./timeline";
import type { MessageView, UploadedFile } from "./contract";
import type { Pending } from "./outbox";

// Reply thread in a side panel (spec 08 section 1). A failed refresh keeps the panel open with an
// error notice; the composer stays usable, and the outbox keeps anything the user sent.
export function ThreadPanel({ parent, replies, isOwner, pending = [], error, onReply, onUpload, onClose, mentionables = [], onRetry, onDiscard }: {
  parent: MessageView; replies: readonly MessageView[]; isOwner: boolean; pending?: readonly Pending[];
  error?: string | undefined; onReply: (text: string, attachmentIds?: readonly string[]) => void; onUpload?: ((file: File) => Promise<UploadedFile>) | undefined; onClose: () => void; mentionables?: readonly { id: string; name: string }[];
  onRetry?: ((clientId: string) => void) | undefined; onDiscard?: ((clientId: string) => void) | undefined;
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
            <header><span className="author">{r.senderName}</span><time dateTime={r.createdAt}>{shortTime(r.createdAt)}</time>{isOwner && r.tainted ? <span className="tainted">tainted</span> : null}</header>
            <div className="text"><MessageText text={r.text} /></div>
          </li>
        ))}
        {pending.map((p) => <PendingItem key={p.clientId} p={p} onRetry={onRetry} onDiscard={onDiscard} />)}
      </ol>
      {isOwner ? <MessageBox onSend={onReply} onUpload={onUpload} testIdPrefix="thread-composer" mentionables={mentionables} draftKey={`${parent.conversationId}/${parent.seq}`} /> : <p className="read-only-note" data-testid="thread-read-only">Members read threads here. Posting in a thread is for the owner.</p>}
    </aside>
  );
}
