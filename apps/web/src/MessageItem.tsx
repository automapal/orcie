import { useRef, useState } from "react";
import { Avatar, hueOf } from "./Avatar";
import { MessageText } from "./MessageText";
import { noticeText } from "./notices";
import { formatLocation } from "./routes";
import { shortTime } from "./timeline";
import { INLINE_IMAGE_TYPES } from "./contract";
import { sizeText } from "./MessageBox";
import type { MessageView } from "./contract";
import { ToolCalls } from "./ToolCalls";
import type { ActivityEntry } from "./contract";

// As the earlier Orcie: agents need no tag (their colour and avatar say who they are); people other than the owner are marked.
const ROLE_WORD: Readonly<Record<MessageView["senderRole"], string>> = { owner: "", member: "Contributor", agent: "", system: "" };
const LONG_PRESS_MS = 450;

/** Only files served by this platform are linked; anything else shows as its name. */
function attachmentHref(url: string): string | undefined {
  return url.startsWith("/api/") && !url.startsWith("//") ? url : undefined;
}

function replyLabel(n: number): string { return n === 1 ? "1 reply" : `${n} replies`; }

async function toClipboard(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}

/** One message in the conversation (spec 08 section 1.1). `showHeader` is false for a follow-on in a run. */
export function MessageItem({ message: m, showHeader, isOwner, focused, onOpenThread, calls }: {
  message: MessageView; showHeader: boolean; isOwner: boolean; focused: boolean; onOpenThread?: ((seq: number) => void) | undefined;
  /** Owner only (L3): the tool calls behind this reply. */
  calls?: readonly ActivityEntry[] | undefined;
}) {
  const [touchOpen, setTouchOpen] = useState(false);
  const [copied, setCopied] = useState<"text" | "link" | undefined>(undefined);
  const press = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const system = m.senderRole === "system";
  const replies = m.replyCount ?? 0;
  const time = shortTime(m.createdAt);

  async function copy(what: "text" | "link") {
    const value = what === "text" ? m.text : new URL(formatLocation({ kind: "conversation", id: m.conversationId, seq: m.seq }), window.location.origin).href;
    if (await toClipboard(value)) { setCopied(what); setTimeout(() => setCopied(undefined), 1500); }
  }
  const startPress = () => { press.current = setTimeout(() => setTouchOpen(true), LONG_PRESS_MS); };
  const endPress = () => { if (press.current) clearTimeout(press.current); };

  const classes = ["post", showHeader ? "post-lead" : "post-follow", `from-${m.senderRole}`, focused ? "post-focused" : "", touchOpen ? "post-actions-open" : ""].filter(Boolean).join(" ");
  return (
    <li className={classes} data-testid="message" data-seq={m.seq} tabIndex={-1} {...(focused ? { "data-highlighted": "true" } : {})}
      onTouchStart={startPress} onTouchEnd={endPress} onTouchMove={endPress} onBlur={() => setTouchOpen(false)}>
      <div className="post-gutter">
        {showHeader && !system ? <Avatar name={m.senderName} /> : <time className="post-hover-time" dateTime={m.createdAt}>{system ? "" : time}</time>}
      </div>
      <div className="post-main">
        {showHeader && !system ? (
          <div className="post-head">
            <span className={`post-author name-hue-${hueOf(m.senderName)}`}>{m.senderName}</span>
            {ROLE_WORD[m.senderRole] ? <span className="post-role">{ROLE_WORD[m.senderRole]}</span> : null}
            <time dateTime={m.createdAt}>{time}</time>
            {isOwner && m.tainted ? <span className="post-tainted" title="Written after reading untrusted content">tainted</span> : null}
          </div>
        ) : null}
        {system
          ? <p className="post-notice">{noticeText(m.noticeCode)}</p>
          : <div className="post-body"><MessageText text={m.text} /></div>}
        {!showHeader && isOwner && m.tainted ? <span className="post-tainted">tainted</span> : null}
        {m.attachments.length > 0 ? (
          <ul className="post-files">
            {m.attachments.map((a, i) => {
              const href = attachmentHref(a.url);
              // U10: an image is shown inline only when the server says its bytes are one of the inline types.
              const inline = href !== undefined && (INLINE_IMAGE_TYPES as readonly string[]).includes(a.contentType);
              return (
                <li key={i} className={inline ? "post-file-image" : "post-file"} data-testid="attachment">
                  {inline ? <a href={href} target="_blank" rel="noopener noreferrer"><img src={href} alt={a.name} loading="lazy" /></a> : null}
                  {href ? <a href={href} rel="noopener" download={inline ? undefined : ""}>{a.name}</a> : <span>{a.name}</span>}
                  {typeof a.size === "number" ? <span className="post-file-size">{sizeText(a.size)}</span> : null}
                </li>
              );
            })}
          </ul>
        ) : null}
        {isOwner && calls && calls.length > 0 ? <ToolCalls calls={calls} /> : null}
        {isOwner && m.workLog && m.workLog.length > 0 && !(calls && calls.length > 0) ? (
          <details className="post-worklog">
            <summary>How this was done ({m.workLog.length})</summary>
            <ol>{m.workLog.map((w, i) => <li key={i}>{w.kind === "tool" && w.tool ? <code>{w.tool}</code> : null} {w.text}</li>)}</ol>
          </details>
        ) : null}
        {replies > 0 ? (onOpenThread ? (
          <button type="button" className="post-thread-link" data-testid="open-thread" onClick={() => onOpenThread(m.seq)}>
            {replyLabel(replies)}{m.lastReplyAt ? <span className="post-thread-when"> · last {shortTime(m.lastReplyAt)}</span> : null}
          </button>
        ) : <span className="post-thread-link">{replyLabel(replies)}</span>) : null}
      </div>
      {!system ? (
        <div className="post-tools" role="group" aria-label="Message actions">
          {onOpenThread ? (
            <button type="button" {...(replies > 0 ? { "data-testid": "reply-action" } : { "data-testid": "open-thread" })} onClick={() => onOpenThread(m.seq)}>Reply in thread</button>
          ) : null}
          <button type="button" data-testid="copy-text" onClick={() => void copy("text")}>{copied === "text" ? "Copied" : "Copy text"}</button>
          <button type="button" data-testid="copy-link" onClick={() => void copy("link")}>{copied === "link" ? "Copied" : "Copy link"}</button>
        </div>
      ) : null}
    </li>
  );
}
