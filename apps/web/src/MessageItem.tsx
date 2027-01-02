import { noticeAction, noticeActionLabel, type NoticeAction } from "./noticeActions";
import { copyText } from "./copyText";
import { useContext, useEffect, useId, useRef, useState } from "react";
import { RelaxedHere } from "./CallDetail";
import { Avatar, hueOf } from "./Avatar";
import { MessageText } from "./MessageText";
import { systemText } from "./notices";
import { formatLocation } from "./routes";
import { shortTime } from "./timeline";
import { INLINE_IMAGE_TYPES } from "./contract";
import { sizeText } from "./MessageBox";
import type { MessageView } from "./contract";
import { senderLabel } from "./senderLabel";
import { ToolCalls } from "./ToolCalls";
import { t, useT } from "./i18n";
import { lanPowerText, lanRefusalText, tryAgainText } from "./notEncrypted";
import { Icon } from "./Icons";
import { retriable } from "./contract";
import { unsentReason } from "./unsent";
import { attachmentHref, displayFileName } from "./fileName";
import type { ActivityEntry } from "./contract";
import { UntrustedReplyMark } from "./ConnectedAgents";
import { TrustMark } from "./TrustMark";
import { useFocusAfter } from "./focusAfter";
import { useBusy } from "./busy";
import { GuestBadge } from "./GuestBadge";
import { channelOf, channelReplyOf, cutText, guestOf } from "./channelBindings";
import { fileInReasonText, fileOutReasonText } from "./heldFiles";

// As the earlier Orcie: agents need no tag (their colour and avatar say who they are); people other than the owner are marked.
const roleWord = (r: MessageView["senderRole"]): string => (r === "member" ? t("msg.role.member") : "");
const LONG_PRESS_MS = 450;

/** #1601 §3.3: a plugin's name, as plain text, cut to 40 characters (by code point, so no half of a pair is left). */
export function pluginName(name: string): string {
  const chars = Array.from(name.trim());
  return chars.length > 40 ? `${chars.slice(0, 39).join("")}…` : chars.join("");
}
/** #1601 §3.3: a post in a plugin's own name (its sender id is `plugin:<pluginId>:<install prefix>`). */
export const fromPluginSelf = (m: Pick<MessageView, "senderId">): boolean => m.senderId.startsWith("plugin:");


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

function replyLabel(n: number): string { return t("msg.replies", { count: n }); }

async function toClipboard(text: string): Promise<boolean> {
  try { await copyText(text); return true; } catch { return false; }
}

/** One message in the conversation (spec 08 section 1.1). `showHeader` is false for a follow-on in a run. */
export function MessageItem({ message: m, showHeader, isOwner, focused, onOpenThread, calls, ownOrg, hostOrg, onNoticeAction, agentName, agentAccount, onDeliveryRetry, onDeliveryDelete, connectedSender, onBlockGuest, onViewBinding, onHeldFile }: {
  message: MessageView; showHeader: boolean; isOwner: boolean; focused: boolean; onOpenThread?: ((seq: number) => void) | undefined;
  /** D111: this Orcie's own label, beside one of our agents' posts in a room where another Orcie's agent has the same name. */
  ownOrg?: string | undefined;
  /** #484: the other Orcie's label, in a guest's mirror; names where a file we could not get was meant to come from. */
  hostOrg?: string | undefined;
  /** Owner only: the one thing to do about a failed turn's notice (Settings, Restart, the agent's DM). */
  onNoticeAction?: ((a: NoticeAction) => void) | undefined;
  agentName?: ((agentId: string) => string | undefined) | undefined;
  /** #229 slice 2: whether a sender is a connected service agent; its tainted replies get the "untrusted reply" mark. */
  connectedSender?: ((senderId: string) => boolean) | undefined;
  /** #474 slice 2: the label of the provider account an agent uses, for a signed-out-account notice. */
  agentAccount?: ((agentId: string) => string | undefined) | undefined;
  /** Owner only (L3): the tool calls behind this reply. */
  calls?: readonly ActivityEntry[] | undefined;
  /** D128, owner only: Retry and Delete on the owner's own failed post to a shared room. */
  onDeliveryRetry?: ((m: MessageView) => Promise<void>) | undefined;
  onDeliveryDelete?: ((m: MessageView) => Promise<void>) | undefined;
  /** #1662 §6.1, owner only: the guest badge's "Block this sender in this group" and "View binding". */
  onBlockGuest?: ((bindingId: string, guestId: string, label: string) => Promise<void>) | undefined;
  onViewBinding?: ((bindingId: string) => void) | undefined;
  /** #1794 slice 5b [automapal-orcie-fe-3] (§4.3): the owner lets a held guest file in or deletes it from the line. */
  onHeldFile?: ((bindingId: string, fileId: string, action: "let_in" | "delete") => Promise<void>) | undefined;
}) {
  const tr = useT();
  const relaxed = useContext(RelaxedHere);
  // #229 slice 2: a connected service's reply is always marked, relaxed or not (Orcie can never check what the service says).
  const fromService = isOwner && m.senderRole === "agent" && connectedSender?.(m.senderId) === true;
  const showTainted = isOwner && m.tainted === true && !relaxed && !fromService; // D134: no warning while relaxed here
  const [touchOpen, setTouchOpen] = useState(false);
  const [copied, setCopied] = useState<"text" | "link" | undefined>(undefined);
  // Lead #375 [automapal-orcie-fe-3]: what a copy did is said in a status that is always there (a button's new name isn't read).
  const [copyNote, setCopyNote] = useState("");
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const press = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const system = m.senderRole === "system";
  const action = system ? noticeAction(m as { noticeCode?: string; noticeAgentId?: unknown; noticeReason?: string }, isOwner) : undefined;
  const paramsAgent = m.noticeParams?.["agent"];
  const resolvedAgent = typeof paramsAgent === "string" && paramsAgent !== "" ? paramsAgent
    : typeof m.noticeAgentId === "string" ? agentName?.(m.noticeAgentId) : undefined;
  const noticeParams = system && resolvedAgent !== undefined && paramsAgent === undefined
    ? { ...(m.noticeParams ?? {}), agent: resolvedAgent } : m.noticeParams;
  const noticeForText = noticeParams === m.noticeParams ? m : { ...m, noticeParams };
  const noticeAccount = system
    ? (typeof m.noticeParams?.["account"] === "string" && m.noticeParams["account"] !== "" ? m.noticeParams["account"]
      : typeof m.noticeAgentId === "string" ? agentAccount?.(m.noticeAgentId) : undefined)
    : undefined;
  const replies = m.replyCount ?? 0;
  const time = shortTime(m.createdAt);
  // #251 [automapal-orcie-fe]: who sent this and when, said once per post. A follow-on in a run shows no name, so it is read
  // (sr-only) before the marks and the text; a lead post shows both, so it is hidden there. Either way the post's buttons are
  // described by it, so "Copy link" says whose message it copies.
  const whoId = useId();
  // #1601 [automapal-orcie-fe-2]: a plugin's post reads "name (plugin)", a linked member's "name via plugin"; neither passes
  // for a person, an agent or the owner (it is stored as a member's line and never carries owner authority).
  const pluginSelf = !system && fromPluginSelf(m);
  const viaName = !system && !pluginSelf && m.viaPlugin ? pluginName(m.viaPluginName || m.viaPlugin) : undefined;
  // #1662 §6.1 [automapal-orcie-fe-3]: a line a chat group sent in. Its name is the vendor's, so it is cut, and core's label and
  // badge say it is a guest, for everyone. Its taint mark is the badge, so the usual one isn't added.
  const guest = system ? undefined : guestOf(m);
  const channel = guest ? channelOf(m) : undefined;
  const reply = system || guest ? undefined : channelReplyOf(m);
  const guestPlugin = guest ? pluginName(m.viaPluginName || m.viaPlugin || "") : "";
  // The group name is the vendor's too, so it is cut to 40, as the room badge does.
  const groupCut = channel?.groupLabel !== undefined ? cutText(channel.groupLabel, 40) : undefined;
  const guestGroup = groupCut ?? tr("msg.guest.groupUnknown");
  const author = pluginSelf ? pluginName(m.senderName) : guest ? cutText(m.senderName, 64) : senderLabel(m);
  const who = system ? "" : guest ? tr("msg.who.guest", { name: author, plugin: guestPlugin, group: guestGroup, time })
    : pluginSelf ? tr("msg.who.plugin", { name: author, time })
    : viaName ? tr("msg.who.via", { name: author, plugin: viaName, time }) : tr("msg.who", { name: author, time });
  const marks = <>
    {guest ? <GuestBadge guestId={m.senderId} bindingId={guest.bindingId} senderLabel={author} entryLabel={channel?.entryLabel}
      groupLabel={groupCut} onBlock={isOwner ? onBlockGuest : undefined} onView={isOwner ? onViewBinding : undefined} /> : null}
    {guest && channel?.removed ? <span className="post-via" data-testid="post-channel-removed">{tr("msg.channel.removed")}</span> : null}
    {showTainted && !guest ? <TrustMark testId="post-tainted" label={tr("msg.tainted")} note={tr("msg.tainted.title")} /> : null}
    {fromService ? <UntrustedReplyMark /> : null}
    {reply ? <span className="post-channel-reply" data-testid="post-channel-reply-state" data-state={reply.state}>
      <TrustMark testId="post-channel-reply"
        label={reply.state === "limited" ? tr("msg.channelReply.limited") : reply.groupLabel ? tr("msg.channelReply.failed", { group: cutText(reply.groupLabel, 40) }) : tr("msg.channelReply.failedAnon")}
        note={reply.state === "limited" ? tr("msg.channelReply.limited.title") : tr("msg.channelReply.failed.title")} /></span> : null}
  </>;

  async function copy(what: "text" | "link") {
    const value = what === "text" ? m.text : new URL(formatLocation({ kind: "conversation", id: m.conversationId, seq: m.seq }), window.location.origin).href;
    if (copyTimer.current) clearTimeout(copyTimer.current);
    if (await toClipboard(value)) {
      setCopied(what); setCopyNote(t(what === "text" ? "msg.copiedText" : "msg.copiedLink"));
      copyTimer.current = setTimeout(() => { setCopied(undefined); setCopyNote(""); }, 1500);
    } else { setCopied(undefined); setCopyNote(t("msg.copyFailed")); }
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
  useEffect(() => () => { if (press.current) clearTimeout(press.current); if (copyTimer.current) clearTimeout(copyTimer.current); }, []);

  const classes = ["post", showHeader ? "post-lead" : "post-follow", guest ? "from-guest" : `from-${m.senderRole}`, focused ? "post-focused" : "", touchOpen ? "post-actions-open" : ""].filter(Boolean).join(" ");
  return (
    <li ref={row} className={classes} data-testid="message" data-seq={m.seq} tabIndex={-1} {...(focused ? { "data-highlighted": "true" } : {})}
      onTouchStart={startPress} onTouchEnd={endPress} onTouchMove={endPress} onBlur={() => setTouchOpen(false)}>
      <div className="post-gutter">
        {showHeader && !system && pluginSelf ? <span className="avatar avatar-md avatar-plugin" data-testid="avatar-plugin" aria-hidden="true"><Icon name="tool" /></span>
          : showHeader && !system ? <Avatar name={m.senderName} /> : <time className="post-hover-time" dateTime={m.createdAt} aria-hidden={system ? undefined : true}>{system ? "" : time}</time>}
      </div>
      <div className="post-main">
        {showHeader && !system ? (
          <div className="post-head">
            <span className={pluginSelf ? "post-author post-author-plugin" : `post-author name-hue-${hueOf(m.senderName)}`}>{author}</span>
            {pluginSelf ? <span className="post-role post-plugin" data-testid="post-plugin">{tr("msg.plugin.tag")}</span> : null}
            {guest ? <span className="post-via post-guest-label" data-testid="post-guest-label">{tr("msg.guest.label", { plugin: guestPlugin, group: guestGroup })}</span> : null}
            {viaName && !guest ? <span className="post-via" data-testid="post-via">{tr("msg.via", { plugin: viaName })}</span> : null}
            {m.senderOrg ? <span className="post-org" data-testid="post-org"> · {m.senderOrg}</span> : ownOrg ? <span className="post-org" data-testid="post-own-org"> · {ownOrg}</span> : null}
            {/* D105: a person from another Orcie holds no role in this org, so the org label stands alone. */}
            {roleWord(m.senderRole) && !m.senderOrg && !pluginSelf ? <span className="post-role" data-testid="post-role">{roleWord(m.senderRole)}</span> : null}
            <time dateTime={m.createdAt}>{time}</time>
            {marks}
            <span hidden id={whoId}>{who}</span>
          </div>
        ) : !system ? <><span className="sr-only" id={whoId} data-testid="post-who">{who}</span>{marks}</> : null}
        {system
          ? <><p className="post-notice">{systemText(noticeForText, isOwner, noticeAccount)}</p>
            {action && onNoticeAction ? <button type="button" className="link notice-action" data-testid="notice-action" data-kind={action.kind}
              onClick={() => onNoticeAction(action)}>{noticeActionLabel(action, m.noticeCode, "agentId" in action ? agentName?.(action.agentId) : undefined)}</button> : null}</>
          : <div className="post-body"><MessageText text={m.text} /></div>}
        {isOwner && (m.delivery === "pending" || m.delivery === "failed") ? <DeliveryState m={m} onRetry={onDeliveryRetry} onDelete={onDeliveryDelete} /> : null}
        {m.attachments.length > 0 ? (
          <ul className="post-files">
            {m.attachments.map((a, i) => {
              const href = attachmentHref(a.url);
              // U10: an image is shown inline only when the server says its bytes are one of the inline types.
              const inline = href !== undefined && (a.state ?? "ready") === "ready" && (INLINE_IMAGE_TYPES as readonly string[]).includes(a.contentType);
              const name = displayFileName(a.name);
              const size = typeof a.size === "number" ? sizeText(a.size) : undefined;
              if (inline) return (
                <li key={i} className="post-file-image" data-testid="attachment">
                  {/* Board #232 [automapal-orcie-fe-4]: the picture and its caption are the same link, so a keyboard or screen
                      reader meets it once, on the caption; the picture stays a click target. */}
                  <a href={href} target="_blank" rel="noopener noreferrer" title={tr("msg.openFull", { name })} tabIndex={-1} aria-hidden="true" data-testid="attachment-image"><img src={href} alt={name} loading="lazy" /></a>
                  <span className="file-cap"><a href={href} target="_blank" rel="noopener noreferrer" className="file-name">{name}</a>{size ? <span className="post-file-size">{size}</span> : null}</span>
                  <FileMarks a={a} name={name} isOwner={isOwner} lineBinding={channelOf(m)?.bindingId} onHeldFile={onHeldFile} />
                </li>
              );
              // Anything else is a download card: what kind of file, its name, its size, and that clicking downloads it.
              // #484: a mirrored post's file may not be here yet (fetching) or never arrive (unavailable, failed): a card without a link.
              const state = a.state ?? "ready";
              const stateText = state === "fetching" ? tr("msg.file.fetching")
                : state === "unavailable" ? tr("msg.file.unavailable", { org: hostOrg ?? tr("msg.file.otherOrg") })
                // #1794 slice 5b [automapal-orcie-fe-3] (§4, §7): a chat guest's file says in words where it stands and why.
                : state === "scanning" ? tr("msg.file.scanning")
                : state === "held" ? tr("msg.file.held")
                : state === "blocked" ? tr("msg.file.blocked", { reason: fileInReasonText(a.code) })
                : state === "failed" && (a.origin || a.code) ? tr("msg.file.guestFailed", { reason: fileInReasonText(a.code) })
                : state === "failed" ? tr("msg.file.failed", { org: hostOrg ?? tr("msg.file.otherOrg") })
                : href ? tr("msg.download") : tr("msg.unavailable");
              const body = <>
                <span className="file-ic" aria-hidden="true">{fileKind(a.contentType)}</span>
                <span className="file-meta"><span className="file-name">{name}</span>
                  <span className="post-file-size" data-testid="attachment-state" data-state={state}>{[size, stateText].filter(Boolean).join(" · ")}</span></span>
              </>;
              return (
                <li key={i} className="post-file" data-testid="attachment" data-state={state}>
                  {href && state === "ready" ? <a className="file-card" href={href} rel="noopener" download="" title={tr("msg.downloadName", { name })}>{body}</a> : <span className="file-card">{body}</span>}
                  <FileMarks a={a} name={name} isOwner={isOwner} lineBinding={channelOf(m)?.bindingId} onHeldFile={onHeldFile} />
                </li>
              );
            })}
          </ul>
        ) : null}
        {isOwner && calls && calls.length > 0 ? <ToolCalls calls={calls} /> : null}
        {isOwner && m.workLog && m.workLog.length > 0 && !(calls && calls.length > 0) ? (
          <details className="post-worklog">
            <summary>{tr("msg.worklog", { count: m.workLog.length })}</summary>
            <ol>{m.workLog.map((w, i) => <li key={i}>{w.kind === "tool" && w.tool ? <code>{w.tool}</code> : null} {w.text}</li>)}</ol>
          </details>
        ) : null}
        {m.steps && m.steps.length > 0 ? (
          // byo-agents §9.3: what the agent published while it worked, shown to everyone as plain text.
          <details className="post-steps" data-testid="post-steps">
            <summary>{tr("msg.steps", { count: m.steps.length, seconds: Math.round(m.steps.reduce((a, s) => a + (s.ms ?? 0), 0) / 1000) })}</summary>
            <ol>{m.steps.map((s, i) => <li key={i} data-status={s.status}>{s.step} · {tr(`msg.step.${s.status}`)}{s.ms !== undefined ? ` · ${Math.round(s.ms / 100) / 10} s` : ""}{s.publicNote ? ` — ${s.publicNote}` : ""}</li>)}</ol>
          </details>
        ) : null}
        {replies > 0 ? (onOpenThread ? (
          <button type="button" className="post-thread-link" data-testid="open-thread" aria-describedby={system ? undefined : whoId} onClick={() => onOpenThread(m.seq)}>
            {replyLabel(replies)}{m.lastReplyAt ? <span className="post-thread-when"> · {tr("msg.lastReply", { time: shortTime(m.lastReplyAt) })}</span> : null}
          </button>
        ) : <span className="post-thread-link">{replyLabel(replies)}</span>) : null}
      </div>
      {!system ? (
        <div className="post-tools" role="group" aria-label={tr("msg.actions")}>
          {onOpenThread && isOwner ? (
            <button type="button" {...(replies > 0 ? { "data-testid": "reply-action" } : { "data-testid": "open-thread" })} aria-describedby={whoId} onClick={() => onOpenThread(m.seq)}>{tr("msg.replyThread")}</button>
          ) : null}
          <button type="button" data-testid="copy-text" aria-describedby={whoId} onClick={() => void copy("text")}>{copied === "text" ? tr("common.copied") : tr("msg.copyText")}</button>
          <button type="button" data-testid="copy-link" aria-describedby={whoId} onClick={() => void copy("link")}>{copied === "link" ? tr("common.copied") : tr("msg.copyLink")}</button>
          <span className="sr-only" role="status" data-testid="copy-status">{copyNote}</span>
        </div>
      ) : null}
    </li>
  );
}

type Attachment = MessageView["attachments"][number];
type HeldAction = "let_in" | "delete";

/** #1794 slice 5b [automapal-orcie-fe-3] (§4.4, §6, §4.3): under a file's card, never inside its link: where a guest's file came
 *  from (a word, with a note that opens), the agent's file that didn't reach the group and why, and the owner's held-file actions. */
function FileMarks({ a, name, isOwner, lineBinding, onHeldFile }: { a: Attachment; name: string; isOwner: boolean; lineBinding: string | undefined;
  onHeldFile: ((bindingId: string, fileId: string, action: HeldAction) => Promise<void>) | undefined }) {
  const tr = useT();
  const bindingId = a.origin?.bindingId ?? lineBinding;
  const notSent = a.notSent;
  const group = notSent?.groupLabel ? cutText(notSent.groupLabel, 40) : "";
  const held = a.state === "held" && isOwner && onHeldFile !== undefined && !!a.id && !!bindingId;
  if (!a.origin && !a.tainted && !notSent && !held) return null;
  // #617 [automapal-orcie-fe-3]: the marks sit in one block under their own card, so on a phone they are not squeezed beside it
  // and the held file's Let in and Delete plainly belong to that file, not to the card next to it.
  return <div className="post-file-marks" data-testid="attachment-marks">
    {a.origin ? <TrustMark testId="attachment-origin" label={tr("msg.file.fromGuest")} note={tr("msg.file.fromGuestNote")} />
      : a.tainted ? <TrustMark testId="attachment-origin" label={tr("msg.file.untrusted")} note={tr("msg.file.untrustedNote")} /> : null}
    {notSent ? <span className="post-file-not-sent" data-testid="attachment-not-sent">{group
      ? tr("msg.file.notSent", { group, reason: fileOutReasonText(notSent.code) })
      : tr("msg.file.notSentNoGroup", { reason: fileOutReasonText(notSent.code) })}</span> : null}
    {a.state === "held" && isOwner && onHeldFile && a.id && bindingId
      ? <HeldFileActions bindingId={bindingId} fileId={a.id} name={name} onHeldFile={onHeldFile} /> : null}
  </div>;
}

/** §4.3: Let in and Delete on a held file's line. Each asks once, naming the file; while it works the button keeps focus and takes
 *  one press (aria-disabled, as DeliveryState); a refusal is an alert and focus goes back to the button. */
function HeldFileActions({ bindingId, fileId, name, onHeldFile }: { bindingId: string; fileId: string; name: string;
  onHeldFile: (bindingId: string, fileId: string, action: HeldAction) => Promise<void> }) {
  const tr = useT();
  const [busy, setBusy] = useState<HeldAction | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [status, setStatus] = useState("");
  const box = useRef<HTMLSpanElement>(null);
  const focusAfter = useFocusAfter(box);
  const { start, end, isBusy } = useBusy();
  const describeId = useId();
  const live = useRef(true);
  useEffect(() => () => { live.current = false; }, []);
  const act = (action: HeldAction) => {
    if (isBusy()) return;
    if (!window.confirm(t(action === "let_in" ? "msg.file.letInConfirm" : "msg.file.deleteConfirm", { name }))) return;
    if (!start()) return;
    setBusy(action); setError(undefined); setStatus("");
    onHeldFile(bindingId, fileId, action).then(() => {
      if (live.current) setStatus(t(action === "let_in" ? "msg.file.letInDone" : "msg.file.deletedDone", { name }));
    }).catch((e: unknown) => {
      if (!live.current) return;
      setError(lanPowerText(e) ?? lanRefusalText(e) ?? (e instanceof Error && e.message ? e.message : tryAgainText(e)));
      focusAfter({ testid: action === "let_in" ? "attachment-let-in" : "attachment-delete" });
    }).finally(() => { end(); if (live.current) setBusy(undefined); });
  };
  return (
    <span ref={box} className="post-file-held">
      <span className="sr-only" id={describeId}>{tr("msg.file.heldDescribe", { name })}</span>
      <button type="button" data-testid="attachment-let-in" aria-disabled={busy !== undefined} aria-describedby={describeId}
        onClick={() => act("let_in")}>{busy === "let_in" ? tr("msg.file.lettingIn") : tr("msg.file.letIn")}</button>{" "}
      <button type="button" data-testid="attachment-delete" aria-disabled={busy !== undefined} aria-describedby={describeId}
        onClick={() => act("delete")}>{busy === "delete" ? tr("delivery.deleting") : tr("common.delete")}</button>
      {error ? <span className="error" role="alert" data-testid="attachment-held-error">{error}</span> : null}
      <span className="sr-only" role="status" data-testid="attachment-held-status">{status}</span>
    </span>
  );
}

/** English, for tests; the dialog asks in the current language. */
export const DELIVERY_DELETE_CONFIRM = t("delivery.confirmDelete", undefined, "en");

/** D128: the owner's post to a shared room while the host hasn't stored it: a clock while pending; "Not sent", why, Retry, Delete. */
export function DeliveryState({ m, onRetry, onDelete }: { m: MessageView; onRetry?: ((m: MessageView) => Promise<void>) | undefined; onDelete?: ((m: MessageView) => Promise<void>) | undefined }) {
  const tr = useT();
  const [busy, setBusy] = useState<"retry" | "delete" | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  // #269 [automapal-orcie-fe-3]: on a refusal focus goes back to the button. Lead #375: while it works the button stays
  // focusable (aria-disabled, not disabled, which dropped focus to the page), a second press does nothing (a ref, so even a
  // press before the next render), and a status that is always there says what is happening.
  const box = useRef<HTMLDivElement>(null);
  const focusAfter = useFocusAfter(box);
  const { start, end, isBusy } = useBusy();
  const reasonId = useId();
  const act = (kind: "retry" | "delete", f: (m: MessageView) => Promise<void>) => {
    if (isBusy()) return;
    if (kind === "delete" && !window.confirm(t("delivery.confirmDelete"))) return;
    if (!start()) return;
    setBusy(kind); setError(undefined);
    f(m).catch((e: unknown) => {
      setError(lanPowerText(e) ?? lanRefusalText(e) ?? (e instanceof Error && e.message ? e.message : tryAgainText(e)));
      focusAfter({ testid: `delivery-${kind}` });
    }).finally(() => { end(); setBusy(undefined); });
  };
  if (m.delivery === "pending") return (
    <div className="post-delivery" data-testid="delivery-pending" role="status"><Icon name="clock" /><span>{tr("delivery.sending")}</span></div>
  );
  const why = m.deliveryFailure ? unsentReason(m.deliveryFailure) : "";
  const canRetry = m.deliveryFailure !== undefined && retriable(m.deliveryFailure);
  return (
    <div ref={box} className="post-delivery post-unsent" data-testid="delivery-failed" data-failure={m.deliveryFailure ?? ""}>
      <span role="alert" className="pending-reason" data-testid="delivery-reason" id={reasonId}>{why ? tr("pending.notSentWhy", { why }) : tr("pending.notSent")}</span>
      {canRetry && onRetry ? <button type="button" data-testid="delivery-retry" aria-disabled={busy !== undefined} aria-describedby={reasonId} onClick={() => act("retry", onRetry)}>{busy === "retry" ? tr("pending.sending") : tr("common.retry")}</button> : null}
      {onDelete ? <button type="button" data-testid="delivery-delete" aria-disabled={busy !== undefined} aria-describedby={reasonId} onClick={() => act("delete", onDelete)}>{busy === "delete" ? tr("delivery.deleting") : tr("common.delete")}</button> : null}
      {error ? <span className="error" role="alert" data-testid="delivery-error">{error}</span> : null}
      <span className="sr-only" role="status" data-testid="delivery-status">{busy === "retry" ? tr("delivery.retryingStatus") : busy === "delete" ? tr("delivery.deletingStatus") : ""}</span>
    </div>
  );
}
