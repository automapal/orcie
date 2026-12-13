import { noticeAction, noticeActionLabel, type NoticeAction } from "./noticeActions";
import { useEffect, useRef, useState } from "react";
import { Avatar, hueOf } from "./Avatar";
import { MessageText } from "./MessageText";
import { systemText } from "./notices";
import { formatLocation } from "./routes";
import { shortTime } from "./timeline";
import { INLINE_IMAGE_TYPES } from "./contract";
import { sizeText } from "./MessageBox";
import type { MessageView } from "./contract";
import { ToolCalls } from "./ToolCalls";
import { attachmentHref, displayFileName } from "./fileName";
import type { ActivityEntry } from "./contract";

/** The owner's word for a tainted message (never the internal "tainted"): what it means and what to do. */
const TAINTED_TITLE = "Written after it read outside content (a web page, a file or someone else's message). Check it before you act on it.";

// As the earlier Orcie: agents need no tag (their colour and avatar say who they are); people other than the owner are marked.
const ROLE_WORD: Readonly<Record<MessageView["senderRole"], string>> = { owner: "", member: "Contributor", agent: "", system: "" };
const LONG_PRESS_MS = 450;


/**
 * A short badge for a download card, from the type the server found in the file's bytes (never the name's extension, so a
 * "report.pdf" the server stored as octet-stream reads FILE). Anything not listed is "FILE".
 */
const KIND_OF_TYPE: ReadonlyMap<string, string> = new Map([
  ["image/png", "PNG"], ["image/jpeg", "JPEG"], ["image/gif", "GIF"], ["image/webp", "WEBP"],
  ["application/pdf", "PDF"], ["application/zip", "ZIP"], ["application/gzip", "GZ"], ["text/plain", "TXT"],
]);
export function fileKind(contentType: string): string {
  return KIND_OF_TYPE.get(contentType.split(";")[0]!.trim().toLowerCase()) ?? "FILE";
}

function replyLabel(n: number): string { return n === 1 ? "1 reply" : `${n} replies`; }

async function toClipboard(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}

/** One message in the conversation (spec 08 section 1.1). `showHeader` is false for a follow-on in a run. */
export function MessageItem({ message: m, showHeader, isOwner, focused, onOpenThread, calls, ownOrg, onNoticeAction, agentName }: {
  message: MessageView; showHeader: boolean; isOwner: boolean; focused: boolean; onOpenThread?: ((seq: number) => void) | undefined;
  /** D111: this Orcie's own label, beside one of our agents' posts in a room where another Orcie's agent has the same name. */
  ownOrg?: string | undefined;
  /** Owner only: the one thing to do about a failed turn's notice (Settings, Restart, the agent's DM). */
  onNoticeAction?: ((a: NoticeAction) => void) | undefined;
  agentName?: ((agentId: string) => string | undefined) | undefined;
  /** Owner only (L3): the tool calls behind this reply. */
  calls?: readonly ActivityEntry[] | undefined;
}) {
  const [touchOpen, setTouchOpen] = useState(false);
  const [copied, setCopied] = useState<"text" | "link" | undefined>(undefined);
  const press = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const system = m.senderRole === "system";
  const action = system ? noticeAction(m as { noticeCode?: string; noticeAgentId?: unknown }, isOwner) : undefined;
  const replies = m.replyCount ?? 0;
  const time = shortTime(m.createdAt);

  async function copy(what: "text" | "link") {
    const value = what === "text" ? m.text : new URL(formatLocation({ kind: "conversation", id: m.conversationId, seq: m.seq }), window.location.origin).href;
    if (await toClipboard(value)) { setCopied(what); setTimeout(() => setCopied(undefined), 1500); }
  }
  const startPress = () => { press.current = setTimeout(() => setTouchOpen(true), LONG_PRESS_MS); };
  const endPress = () => { if (press.current) clearTimeout(press.current); };
  const row = useRef<HTMLLIElement>(null);
  // A long-pressed message's actions close when the list scrolls or the user touches anywhere else.
  useEffect(() => {
    if (!touchOpen) return;
    const close = () => setTouchOpen(false);
    const outside = (e: Event) => { if (!(e.target instanceof Node && row.current?.contains(e.target))) close(); };
    window.addEventListener("scroll", close, true);
    document.addEventListener("touchstart", outside, true);
    return () => { window.removeEventListener("scroll", close, true); document.removeEventListener("touchstart", outside, true); };
  }, [touchOpen]);
  useEffect(() => () => { if (press.current) clearTimeout(press.current); }, []);

  const classes = ["post", showHeader ? "post-lead" : "post-follow", `from-${m.senderRole}`, focused ? "post-focused" : "", touchOpen ? "post-actions-open" : ""].filter(Boolean).join(" ");
  return (
    <li ref={row} className={classes} data-testid="message" data-seq={m.seq} tabIndex={-1} {...(focused ? { "data-highlighted": "true" } : {})}
      onTouchStart={startPress} onTouchEnd={endPress} onTouchMove={endPress} onBlur={() => setTouchOpen(false)}>
      <div className="post-gutter">
        {showHeader && !system ? <Avatar name={m.senderName} /> : <time className="post-hover-time" dateTime={m.createdAt}>{system ? "" : time}</time>}
      </div>
      <div className="post-main">
        {showHeader && !system ? (
          <div className="post-head">
            <span className={`post-author name-hue-${hueOf(m.senderName)}`}>{m.senderName}</span>
            {m.senderOrg ? <span className="post-org" data-testid="post-org"> · {m.senderOrg}</span> : ownOrg ? <span className="post-org" data-testid="post-own-org"> · {ownOrg}</span> : null}
            {/* D105: a person from another Orcie holds no role in this org, so the org label stands alone. */}
            {ROLE_WORD[m.senderRole] && !m.senderOrg ? <span className="post-role" data-testid="post-role">{ROLE_WORD[m.senderRole]}</span> : null}
            <time dateTime={m.createdAt}>{time}</time>
            {isOwner && m.tainted ? <span className="post-tainted" data-testid="post-tainted" title={TAINTED_TITLE}>read outside content</span> : null}
          </div>
        ) : null}
        {system
          ? <><p className="post-notice">{systemText(m, isOwner)}</p>
            {action && onNoticeAction ? <button type="button" className="link notice-action" data-testid="notice-action" data-kind={action.kind}
              onClick={() => onNoticeAction(action)}>{noticeActionLabel(action, m.noticeCode, "agentId" in action ? agentName?.(action.agentId) : undefined)}</button> : null}</>
          : <div className="post-body"><MessageText text={m.text} /></div>}
        {!showHeader && isOwner && m.tainted ? <span className="post-tainted" data-testid="post-tainted" title={TAINTED_TITLE}>read outside content</span> : null}
        {m.attachments.length > 0 ? (
          <ul className="post-files">
            {m.attachments.map((a, i) => {
              const href = attachmentHref(a.url);
              // U10: an image is shown inline only when the server says its bytes are one of the inline types.
              const inline = href !== undefined && (INLINE_IMAGE_TYPES as readonly string[]).includes(a.contentType);
              const name = displayFileName(a.name);
              const size = typeof a.size === "number" ? sizeText(a.size) : undefined;
              if (inline) return (
                <li key={i} className="post-file-image" data-testid="attachment">
                  <a href={href} target="_blank" rel="noopener noreferrer" title={`Open ${name} full size`}><img src={href} alt={name} loading="lazy" /></a>
                  <span className="file-cap"><a href={href} target="_blank" rel="noopener noreferrer" className="file-name">{name}</a>{size ? <span className="post-file-size">{size}</span> : null}</span>
                </li>
              );
              // Anything else is a download card: what kind of file, its name, its size, and that clicking downloads it.
              const body = <>
                <span className="file-ic" aria-hidden="true">{fileKind(a.contentType)}</span>
                <span className="file-meta"><span className="file-name">{name}</span>
                  <span className="post-file-size">{[size, href ? "Download" : "Not available"].filter(Boolean).join(" · ")}</span></span>
              </>;
              return (
                <li key={i} className="post-file" data-testid="attachment">
                  {href ? <a className="file-card" href={href} rel="noopener" download="" title={`Download ${name}`}>{body}</a> : <span className="file-card">{body}</span>}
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
          {onOpenThread && isOwner ? (
            <button type="button" {...(replies > 0 ? { "data-testid": "reply-action" } : { "data-testid": "open-thread" })} onClick={() => onOpenThread(m.seq)}>Reply in thread</button>
          ) : null}
          <button type="button" data-testid="copy-text" onClick={() => void copy("text")}>{copied === "text" ? "Copied" : "Copy text"}</button>
          <button type="button" data-testid="copy-link" onClick={() => void copy("link")}>{copied === "link" ? "Copied" : "Copy link"}</button>
        </div>
      ) : null}
    </li>
  );
}
