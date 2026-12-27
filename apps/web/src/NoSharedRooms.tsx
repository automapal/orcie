// D119: per-agent "Don't add to shared rooms" (the C4 rooms shared between Orcies, both ways). The agent's menu has the switch;
// turning it on while the agent is in shared rooms first asks, listing them, and only then does it leave them (as with Remove).
// The pickers only hide such an agent; the server refuses the add with 409 agent_not_shareable, and these words explain it.
import { useEffect, useId, useRef, useState } from "react";
import { ApiError, type SharedRoomRef } from "./api";
import { t, useT } from "./i18n";
import { trapTab, useReturnFocus, type ReturnFocusTo } from "./modalFocus";

/** D119's words, in the chosen language (read when used, so a language switch applies at once). */
export const NO_SHARED_TEXT = {
  get menu() { return t("noShared.menu"); },
  confirmTitle: (name: string) => t("noShared.confirmTitle", { name }),
  confirmBody: (name: string, n: number) => (n === 1 ? t("noShared.confirmBody.one", { name }) : t("noShared.confirmBody.many", { name, count: n })),
  confirm: (name: string) => t("noShared.confirm", { name }),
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
  // #450 [automapal-orcie-fe-4]: one change at a time: a second press while the first is on its way sends nothing.
  const busy = useRef(false);
  async function toggle() {
    if (busy.current) return;
    busy.current = true;
    try {
      if (off) { await onSet(true, false); note({ text: NO_SHARED_TEXT.off(name), error: false }); return; }
      await onSet(false, false); note({ text: NO_SHARED_TEXT.on(name), error: false });
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.code === "agent_in_shared_rooms" && e.rooms?.length) { setAsk(e.rooms); return; }
      note({ text: NO_SHARED_TEXT.failed, error: true });
    } finally { busy.current = false; }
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
  // [automapal-orcie-fe-3] a11y pass: while it is taking the agent out, Cancel and Confirm stay focusable (aria-disabled, and
  // a second press does nothing), so the keyboard stays on Confirm and a failure finds it there, read with the error. The
  // dialog is described by what it will do, and the busy words are said in a status line.
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const cancel = useRef<HTMLButtonElement>(null);
  const ids = useId();
  useEffect(() => { cancel.current?.focus(); }, []);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !busyRef.current) onClose(); };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [busy, onClose]);
  async function go() {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setError(undefined);
    try { await onConfirm(); } catch { setError(NO_SHARED_TEXT.failed); busyRef.current = false; setBusy(false); }
  }
  return (
    <div className="modal-backdrop" data-testid="shared-leave-dialog">
      <div className="modal" role="dialog" aria-modal="true" onKeyDown={trapTab} aria-labelledby={`${ids}-title`} aria-describedby={`${ids}-body`}>
        <h2 id={`${ids}-title`}>{NO_SHARED_TEXT.confirmTitle(name)}</h2>
        <p id={`${ids}-body`}>{NO_SHARED_TEXT.confirmBody(name, rooms.length)}</p>
        {/* #450 [automapal-orcie-fe-4]: Confirm, its busy words and the list say which agent they are about. */}
        <ul className="shared-leave-rooms" aria-label={tr("noShared.roomsLabel", { name })}>
          {rooms.map((r) => <li key={r.id} data-testid="shared-leave-room">#{r.title}</li>)}
        </ul>
        {error ? <p className="error" role="alert" data-testid="shared-leave-error" id={`${ids}-error`}>{error}</p> : null}
        <div className="modal-actions">
          <button type="button" ref={cancel} data-testid="shared-leave-cancel" onClick={() => { if (!busyRef.current) onClose(); }} aria-disabled={busy}>{tr("common.cancel")}</button>
          <button type="button" className="danger" data-testid="shared-leave-confirm" aria-describedby={error ? `${ids}-error` : undefined} onClick={() => void go()} aria-disabled={busy}>{busy ? tr("noShared.takingOut", { name }) : NO_SHARED_TEXT.confirm(name)}</button>
        </div>
        <p className="sr-only" role="status" data-testid="shared-leave-status">{busy ? tr("noShared.takingOut", { name }) : ""}</p>
      </div>
    </div>
  );
}
