import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { MessageBox } from "./MessageBox";
import { UntrustedReplyMark } from "./ConnectedAgents";
import { t, useT } from "./i18n";
import { senderLabel } from "./senderLabel";
import { PendingItem, spokenText, usePendingFocus } from "./MessagePane";
import { MessageText } from "./MessageText";
import { shortTime } from "./timeline";
import type { MessageView, UploadedFile } from "./contract";
import type { Pending } from "./outbox";

// Reply thread in a side panel (spec 08 section 1). A failed refresh keeps the panel open with an
// error notice; the composer stays usable, and the outbox keeps anything the user sent.
// #189 (D140): words in en and zh-CN through t(); the English is unchanged. [automapal-orcie-fe-4]
export function ThreadPanel({ parent, replies, isOwner, pending = [], error, loaded = true, onReply, onUpload, onClose, mentionables = [], onRetry, onDiscard, connectedSender }: {
  parent: MessageView; replies: readonly MessageView[]; isOwner: boolean; pending?: readonly Pending[];
  error?: string | undefined; onReply: (text: string, attachmentIds?: readonly string[]) => void; onUpload?: ((file: File) => Promise<UploadedFile>) | undefined; onClose: () => void; mentionables?: readonly { id: string; name: string }[];
  onRetry?: ((clientId: string) => void) | undefined; onDiscard?: ((clientId: string) => void) | undefined;
  /** #229 slice 2: whether a sender is a connected service agent; its replies are always marked untrusted. */
  connectedSender?: ((senderId: string) => boolean) | undefined;
  /** Whether the thread's replies have been fetched; until then none count as new (the announcer's baseline waits for it). */
  loaded?: boolean | undefined;
}) {
  const tr = useT(); // re-render in the new language
  const pend = usePendingFocus(pending, isOwner ? "thread-composer-input" : undefined, onRetry, onDiscard); // #269
  const sorted = [...replies].sort((a, b) => a.seq - b.seq);
  // Room chat a11y [automapal-orcie-fe]: opening a thread left focus on the message, so the panel was many Tabs away (at 390
  // it covers the list). Its heading takes focus when a thread opens, and Esc closes it (a mention list's Esc is its own).
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, [parent.conversationId, parent.seq]);
  // Thread a11y [automapal-orcie-fe-3] (lead #333): an agent's answer in the thread arrived silently; the list isn't live (the
  // main pane's announcer leaves thread replies out). As there (#463), a polite region of its own reads new agent replies once,
  // sender and text: what was there once the thread loaded is the baseline, and at most the last 3 of a burst are spoken.
  const newest = sorted.length > 0 ? sorted[sorted.length - 1]!.seq : 0;
  const [said, setSaid] = useState<readonly { seq: number; text: string }[]>([]);
  const heard = useRef<{ key: string; seq: number } | undefined>(undefined);
  const threadKey = `${parent.conversationId}/${parent.seq}`;
  useEffect(() => {
    if (!loaded) return;
    const from = heard.current?.key === threadKey ? heard.current.seq : undefined;
    heard.current = { key: threadKey, seq: Math.max(newest, from ?? 0) };
    if (from === undefined) { setSaid([]); return; }
    if (newest <= from) return;
    const fresh = sorted.filter((m) => m.seq > from && m.senderRole === "agent").slice(-3);
    if (fresh.length > 0) setSaid((s) => [...s, ...fresh.map((m) => ({ seq: m.seq, text: tr("pane.said", { name: senderLabel(m), text: spokenText(m.text) }) }))].slice(-3));
  }, [newest, loaded, threadKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // #272 [automapal-orcie-frontend]: Escape while an input method is composing (pinyin) cancels the composition; it closed the
  // whole thread, so the draft's place and focus were lost mid-word. Only an Escape outside a composition closes it.
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.defaultPrevented || e.nativeEvent.isComposing || e.keyCode === 229) return;
    e.preventDefault(); onClose();
  };
  // #272: the error describes the heading (focus lands there on open), and while the replies load a status says so, so the
  // panel is never a bare heading over an empty list. The parent and the replies list are named.
  const errorId = useId();
  return (
    <aside className="thread" data-testid="thread-panel" aria-label={t("thread.label")} onKeyDown={onKey}>
      <header className="thread-header">
        <h2 ref={heading} tabIndex={-1} data-testid="thread-heading" {...(error ? { "aria-describedby": errorId } : {})}>{t("thread.heading")}</h2>
        <button type="button" data-testid="thread-close" onClick={onClose} aria-label={t("thread.closeLabel")}>{t("thread.close")}</button>
      </header>
      {error ? <p data-testid="thread-error" id={errorId} role="alert" className="error">{t("thread.error")}</p> : null}
      <div className="thread-parent" data-testid="thread-parent" role="group" aria-label={t("thread.parent", { name: senderLabel(parent) })}>
        <span className="author">{senderLabel(parent)}</span>
        <div className="text"><MessageText text={parent.text} /></div>
      </div>
      {!loaded && !error ? <p className="admin-sub" role="status" data-testid="thread-loading">{t("common.loading")}</p> : null}
      <ol className="thread-replies" aria-label={t("thread.replies")}>
        {sorted.map((r) => (
          <li key={r.seq} data-testid="thread-reply" data-seq={r.seq} className={`message role-${r.senderRole}`}>
            <header><span className="author">{senderLabel(r)}</span><time dateTime={r.createdAt}>{shortTime(r.createdAt)}</time>{isOwner && r.senderRole === "agent" && connectedSender?.(r.senderId) ? <UntrustedReplyMark /> : isOwner && r.tainted ? <span className="tainted">{t("thread.tainted")}</span> : null}</header>
            <div className="text"><MessageText text={r.text} /></div>
          </li>
        ))}
        {pending.map((p) => <PendingItem key={p.clientId} p={p} onRetry={pend.onRetry} onDiscard={pend.onDiscard} />)}
      </ol>
      <div className="sr-only" aria-live="polite" data-testid="thread-announcer">{said.map((x) => <p key={x.seq}>{x.text}</p>)}</div>
      {isOwner ? <MessageBox onSend={onReply} onUpload={onUpload} testIdPrefix="thread-composer" mentionables={mentionables} draftKey={`${parent.conversationId}/${parent.seq}`} /> : <p className="read-only-note" data-testid="thread-read-only">{t("thread.readOnly")}</p>}
    </aside>
  );
}
