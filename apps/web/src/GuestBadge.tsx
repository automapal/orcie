// #1662 slice 5 [automapal-orcie-fe-3] (docs/design/d1662-chat-channels.md §6.1): the guest badge on a line a chat group sent in
// through a channel. It is core's own element, never the sender's text, so a sender named "Ann (owner)" still shows as a guest, and
// it shows to everyone, relaxed or not. Like TrustMark it is a button that shows its explanation as visible text (aria-expanded,
// aria-controls while open, Esc closes it and focus stays on the badge). The open panel names the channel entry and the room's
// binding; for the owner it adds "Block this sender in this group" and "View binding".
import { useId, useRef, useState, type KeyboardEvent } from "react";
import { useT } from "./i18n";
import { useBusy } from "./busy";

export function GuestBadge({ guestId, bindingId, senderLabel, entryLabel, groupLabel, onBlock, onView }: {
  guestId: string;
  bindingId: string;
  /** The sender's name as shown (already cut); it becomes the block rule's label. */
  senderLabel: string;
  entryLabel?: string | undefined;
  groupLabel?: string | undefined;
  /** Owner only. */
  onBlock?: ((bindingId: string, guestId: string, label: string) => Promise<void>) | undefined;
  onView?: ((bindingId: string) => void) | undefined;
}) {
  const tr = useT();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<"idle" | "blocking" | "blocked" | "failed">("idle");
  const badge = useRef<HTMLButtonElement>(null);
  const { start, end, isBusy } = useBusy();
  const close = () => { setOpen(false); badge.current?.focus(); };
  function onKey(e: KeyboardEvent) {
    if (e.key !== "Escape" || !open || e.defaultPrevented) return;
    e.preventDefault();
    close();
  }
  const block = () => {
    if (!onBlock || isBusy() || state === "blocked" || !start()) return;
    setState("blocking");
    onBlock(bindingId, guestId, senderLabel).then(() => {
      setState("blocked");
      // The Block button goes away; focus stays in the panel, on the badge.
      badge.current?.focus();
    }, () => setState("failed")).finally(end);
  };
  const group = groupLabel ?? tr("msg.guest.groupUnknown");
  return <>
    <button ref={badge} type="button" className="post-tainted post-guest" data-testid="post-guest" aria-expanded={open}
      aria-controls={open ? id : undefined} title={open ? undefined : tr("msg.guest.open")}
      onClick={() => setOpen((o) => !o)} onKeyDown={onKey}>{tr("msg.guest.tag")}</button>
    {open ? (
      <div className="post-mark-note post-guest-note" id={id} role="group" aria-label={tr("msg.guest.open")} data-testid="post-guest-note" onKeyDown={onKey}>
        <span className="post-guest-line">{tr("msg.guest.note")}</span>
        {entryLabel ? <span className="post-guest-line" data-testid="post-guest-entry">{tr("msg.guest.entry", { entry: entryLabel })}</span> : null}
        <span className="post-guest-line" data-testid="post-guest-binding">{tr("msg.guest.binding", { group })}</span>
        {onBlock || onView ? <span className="post-guest-actions">
          {onBlock && state !== "blocked" ? (
            <button type="button" data-testid="post-guest-block" aria-disabled={state === "blocking"} onClick={block}>
              {state === "blocking" ? tr("msg.guest.blocking") : tr("msg.guest.block")}
            </button>
          ) : null}
          {onView ? <button type="button" data-testid="post-guest-view" onClick={() => onView(bindingId)}>{tr("msg.guest.view")}</button> : null}
        </span> : null}
        {onBlock ? <span className="sr-only" role="status" data-testid="post-guest-status">{state === "blocking" ? tr("msg.guest.blocking") : ""}</span> : null}
        {state === "blocked" ? <span className="post-guest-line" role="status" data-testid="post-guest-blocked">{tr("msg.guest.blocked")}</span> : null}
        {state === "failed" ? <span className="error" role="alert" data-testid="post-guest-error">{tr("msg.guest.blockFailed")}</span> : null}
      </div>
    ) : null}
  </>;
}
