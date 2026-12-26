// Board #232 [automapal-orcie-fe-4]: the "Are you sure?" strip a row shows in place of a destructive button. Named by its
// question (role=group, aria-labelledby) so a screen reader hears what is being confirmed; Escape cancels like the Cancel button.
import { useEffect, useId, useRef, type ReactNode } from "react";
// #334 [automapal-orcie-fe-2]: `busy` while the danger button's request runs: the strip stays and the pressed button keeps
// focus (callers make it aria-disabled), Cancel is aria-disabled, and Escape is taken but does nothing.
// #235 [automapal-orcie-fe]: an Escape something inside already handled (default prevented) is left alone, so it doesn't also
// cancel the strip; focus lands on Cancel when the strip opens (the opener button went away with it), unless a caller already
// put it inside; and "Working on it…" is said in a status line that is always mounted, so screen readers hear the wait start.
// Turning back a second press of the confirm button is the caller's job (a ref, see PeoplePage `going` and useBusy).
import { useT } from "./i18n";

export function InlineConfirm({ ask, cancelTestid, onCancel, busy = false, children }: { ask: string; cancelTestid: string; onCancel: () => void; busy?: boolean; children: ReactNode }) {
  const tr = useT();
  const id = useId();
  const group = useRef<HTMLSpanElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!group.current?.contains(document.activeElement)) cancelRef.current?.focus();
  }, []);
  const cancel = () => {
    if (!busy) onCancel();
  };
  return (
    <span className="admin-confirm" role="group" aria-labelledby={id} ref={group}
      onKeyDown={(e) => { if (e.key !== "Escape" || e.defaultPrevented) return; e.preventDefault(); e.stopPropagation(); cancel(); }}>
      <span id={id}>{ask}</span>
      {children}
      <button type="button" ref={cancelRef} data-testid={cancelTestid} aria-disabled={busy} onClick={cancel}>{tr("common.cancel")}</button>
      <span className="sr-only" role="status" data-testid={`${cancelTestid}-status`}>{busy ? tr("common.confirm.busy") : ""}</span>
    </span>
  );
}
