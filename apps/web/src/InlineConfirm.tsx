// Board #232 [automapal-orcie-fe-4]: the "Turn off Ann? [Turn off] [Cancel]" strip used on People and Invites. It is a group
// named by its question, so a screen reader says what the danger button is about, and Escape cancels like the Cancel button.
import { useId, type ReactNode } from "react";
// #334 [automapal-orcie-fe-2]: `busy` while the danger button's request runs: the strip stays (so focus stays on the button
// pressed), Cancel is aria-disabled, and Escape is taken but does nothing.
import { useT } from "./i18n";

export function InlineConfirm({ ask, cancelTestid, onCancel, busy = false, children }: { ask: string; cancelTestid: string; onCancel: () => void; busy?: boolean; children: ReactNode }) {
  const tr = useT();
  const id = useId();
  return (
    <span className="admin-confirm" role="group" aria-labelledby={id} onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); if (busy) e.preventDefault(); else onCancel(); } }}>
      <span id={id}>{ask}</span>
      {children}
      <button type="button" data-testid={cancelTestid} aria-disabled={busy} onClick={() => { if (!busy) onCancel(); }}>{tr("common.cancel")}</button>
    </span>
  );
}
