// Board #232 [automapal-orcie-fe-4]: the "Turn off Ann? [Turn off] [Cancel]" strip used on People and Invites. It is a group
// named by its question, so a screen reader says what the danger button is about, and Escape cancels like the Cancel button.
// [automapal-orcie-frontend]: Escape skips a key something inside already handled and marks its own as handled, and while
// `busy` (the danger call is out) Cancel is aria-disabled and neither it nor Escape cancels.
import { useId, type ReactNode } from "react";
import { useT } from "./i18n";

export function InlineConfirm({ ask, cancelTestid, onCancel, busy = false, children }: { ask: string; cancelTestid: string; onCancel: () => void; busy?: boolean; children: ReactNode }) {
  const tr = useT();
  const id = useId();
  return (
    <span className="admin-confirm" role="group" aria-labelledby={id} onKeyDown={(e) => { if (e.key !== "Escape" || e.defaultPrevented) return; e.preventDefault(); e.stopPropagation(); if (!busy) onCancel(); }}>
      <span id={id}>{ask}</span>
      {children}
      <button type="button" aria-disabled={busy} data-testid={cancelTestid} onClick={() => { if (!busy) onCancel(); }}>{tr("common.cancel")}</button>
    </span>
  );
}
