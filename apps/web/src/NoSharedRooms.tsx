// D119: per-agent "Don't add to shared rooms" (the C4 rooms shared between Orcies, both ways). The agent's menu has the switch;
// turning it on while the agent is in shared rooms first asks, listing them, and only then does it leave them (as with Remove).
// The pickers only hide such an agent; the server refuses the add with 409 agent_not_shareable, and these words explain it.
import { useEffect, useRef, useState } from "react";
import { ApiError, type SharedRoomRef } from "./api";
import { t, useT } from "./i18n";
import { trapTab, useReturnFocus, type ReturnFocusTo } from "./modalFocus";

/** D119's words, in the chosen language (read when used, so a language switch applies at once). */
export const NO_SHARED_TEXT = {
  get menu() { return t("noShared.menu"); },
  confirmTitle: (name: string) => t("noShared.confirmTitle", { name }),
  confirmBody: (name: string, n: number) => (n === 1 ? t("noShared.confirmBody.one", { name }) : t("noShared.confirmBody.many", { name, count: n })),
  get confirm() { return t("noShared.confirm"); },
  on: (name: string) => t("noShared.on", { name }),
  left: (name: string, n: number) => (n === 1 ? t("noShared.left.one", { name }) : t("noShared.left.many", { name, count: n })),
  off: (name: string) => t("noShared.off", { name }),
  get failed() { return t("noShared.failed"); },
  pickerHidden: (n: number) => (n === 1 ? t("noShared.pickerHidden.one", { menu: t("noShared.menu") }) : t("noShared.pickerHidden.many", { count: n, menu: t("noShared.menu") })),
};

/** The refusal of an add or a share, by the server's code: names the agent when we know it. */
export function notShareableText(e: unknown, agentName?: string, what: "add" | "share" = "add"): string | undefined {
  if (!(e instanceof ApiError) || e.status !== 409 || e.code !== "agent_not_shareable") return undefined;
  const menu = t("noShared.menu");
  return agentName
    ? what === "share" ? t("noShared.refused.share", { name: agentName, menu }) : t("noShared.refused.add", { name: agentName, menu })
    : t("noShared.refused.anyone", { menu });
}

/** The menu's switch. `onSet(on, leave)` throws ApiError 409 agent_in_shared_rooms (with rooms) while it is in shared rooms. */
export function useNoSharedRooms(name: string, off: boolean, onSet: (on: boolean, leave: boolean) => Promise<void>, note: (n: { text: string; error: boolean }) => void, returnFocusTo?: ReturnFocusTo) {
  const [ask, setAsk] = useState<readonly SharedRoomRef[] | undefined>(undefined);
  async function toggle() {
    try {
      if (off) { await onSet(true, false); note({ text: NO_SHARED_TEXT.off(name), error: false }); return; }
      await onSet(false, false); note({ text: NO_SHARED_TEXT.on(name), error: false });
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.code === "agent_in_shared_rooms" && e.rooms?.length) { setAsk(e.rooms); return; }
      note({ text: NO_SHARED_TEXT.failed, error: true });
    }
  }
  const dialog = ask ? (
    <LeaveSharedDialog name={name} rooms={ask} returnFocusTo={returnFocusTo} onClose={() => setAsk(undefined)}
      onConfirm={async () => { await onSet(false, true); const n = ask.length; setAsk(undefined); note({ text: NO_SHARED_TEXT.left(name, n), error: false }); }} />
  ) : null;
  return { toggle, dialog };
}

export function LeaveSharedDialog({ name, rooms, onConfirm, onClose, returnFocusTo }: { name: string; rooms: readonly SharedRoomRef[]; onConfirm: () => Promise<void>; onClose: () => void; returnFocusTo?: ReturnFocusTo | undefined }) {
  const tr = useT();
  useReturnFocus({ fallback: () => returnFocusTo?.current });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => { cancel.current?.focus(); }, []);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) onClose(); };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [busy, onClose]);
  // Dialog a11y [automapal-orcie-fe-3] (lead #333): disabling the pressed button while busy dropped focus on <body>, and it
  // stayed there after a refusal. The buttons say aria-disabled and ignore presses instead, so focus stays on Confirm; the
  // dialog is described by its body, which names how many rooms it leaves.
  async function go() {
    if (busy) return;
    setBusy(true); setError(undefined);
    try { await onConfirm(); } catch { setError(NO_SHARED_TEXT.failed); setBusy(false); }
  }
  return (
    <div className="modal-backdrop" data-testid="shared-leave-dialog">
      <div className="modal" role="dialog" aria-modal="true" onKeyDown={trapTab} aria-labelledby="shared-leave-title" aria-describedby="shared-leave-body">
        <h2 id="shared-leave-title">{NO_SHARED_TEXT.confirmTitle(name)}</h2>
        <p id="shared-leave-body">{NO_SHARED_TEXT.confirmBody(name, rooms.length)}</p>
        <ul className="shared-leave-rooms">
          {rooms.map((r) => <li key={r.id} data-testid="shared-leave-room">#{r.title}</li>)}
        </ul>
        {error ? <p className="error" role="alert" data-testid="shared-leave-error">{error}</p> : null}
        <div className="modal-actions">
          <button type="button" ref={cancel} data-testid="shared-leave-cancel" onClick={() => { if (!busy) onClose(); }} aria-disabled={busy}>{tr("common.cancel")}</button>
          <button type="button" className="danger" data-testid="shared-leave-confirm" onClick={() => void go()} aria-disabled={busy}>{busy ? tr("noShared.takingOut") : NO_SHARED_TEXT.confirm}</button>
        </div>
      </div>
    </div>
  );
}
