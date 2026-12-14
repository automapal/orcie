// D119: per-agent "Don't add to shared rooms" (the C4 rooms shared between Orcies, both ways). The agent's menu has the switch;
// turning it on while the agent is in shared rooms first asks, listing them, and only then does it leave them (as with Remove).
// The pickers only hide such an agent; the server refuses the add with 409 agent_not_shareable, and these words explain it.
import { useEffect, useRef, useState } from "react";
import { ApiError, type SharedRoomRef } from "./api";

export const NO_SHARED_TEXT = {
  menu: "Don't add to shared rooms",
  confirmTitle: (name: string) => `Take ${name} out of shared rooms?`,
  confirmBody: (name: string, n: number) => `${name} is in ${n === 1 ? "a room" : `${n} rooms`} shared with another Orcie. It leaves ${n === 1 ? "it" : "them"} now, as with Remove, and the other side sees it leave. Its rooms on this Orcie alone stay as they are.`,
  confirm: "Take it out and switch on",
  on: (name: string) => `${name} won't be added to shared rooms.`,
  left: (name: string, n: number) => `${name} left ${n === 1 ? "1 shared room" : `${n} shared rooms`} and won't be added to shared rooms.`,
  off: (name: string) => `${name} can be added to shared rooms again. It wasn't put back in any room.`,
  failed: "Could not change that. Try again.",
  pickerHidden: (n: number) => `${n === 1 ? "1 agent is" : `${n} agents are`} set to "Don't add to shared rooms" and not listed.`,
} as const;

/** The refusal of an add or a share, by the server's code: names the agent when we know it. */
export function notShareableText(e: unknown, agentName?: string, what: "add" | "share" = "add"): string | undefined {
  if (!(e instanceof ApiError) || e.status !== 409 || e.code !== "agent_not_shareable") return undefined;
  return agentName
    ? what === "share" ? `${agentName} is in this room and set to "Don't add to shared rooms". Take it out of the room, or switch that off in its menu, first.`
      : `${agentName} is set to "Don't add to shared rooms". Switch that off in its menu first.`
    : `An agent in this room is set to "Don't add to shared rooms". Take it out of the room, or switch that off in its menu, first.`;
}

/** The menu's switch. `onSet(on, leave)` throws ApiError 409 agent_in_shared_rooms (with rooms) while it is in shared rooms. */
export function useNoSharedRooms(name: string, off: boolean, onSet: (on: boolean, leave: boolean) => Promise<void>, note: (n: { text: string; error: boolean }) => void) {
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
    <LeaveSharedDialog name={name} rooms={ask} onClose={() => setAsk(undefined)}
      onConfirm={async () => { await onSet(false, true); const n = ask.length; setAsk(undefined); note({ text: NO_SHARED_TEXT.left(name, n), error: false }); }} />
  ) : null;
  return { toggle, dialog };
}

export function LeaveSharedDialog({ name, rooms, onConfirm, onClose }: { name: string; rooms: readonly SharedRoomRef[]; onConfirm: () => Promise<void>; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => { cancel.current?.focus(); }, []);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) onClose(); };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [busy, onClose]);
  async function go() {
    setBusy(true); setError(undefined);
    try { await onConfirm(); } catch { setError(NO_SHARED_TEXT.failed); setBusy(false); }
  }
  return (
    <div className="modal-backdrop" data-testid="shared-leave-dialog">
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="shared-leave-title">
        <h2 id="shared-leave-title">{NO_SHARED_TEXT.confirmTitle(name)}</h2>
        <p>{NO_SHARED_TEXT.confirmBody(name, rooms.length)}</p>
        <ul className="shared-leave-rooms">
          {rooms.map((r) => <li key={r.id} data-testid="shared-leave-room">#{r.title}</li>)}
        </ul>
        {error ? <p className="error" role="alert" data-testid="shared-leave-error">{error}</p> : null}
        <div className="modal-actions">
          <button type="button" ref={cancel} data-testid="shared-leave-cancel" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className="danger" data-testid="shared-leave-confirm" onClick={() => void go()} disabled={busy}>{busy ? "Taking it out…" : NO_SHARED_TEXT.confirm}</button>
        </div>
      </div>
    </div>
  );
}
