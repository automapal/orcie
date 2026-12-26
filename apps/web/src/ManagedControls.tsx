// #467 [automapal-orcie-fe-4]: a manager's Stop, Pause and Resume for an agent they manage (be-3's #1320, lead on #1317 item 1),
// shown in the member's chat with that agent. A member does not read the agent's pause state, so Pause and Resume are both offered
// and the line under them says what the last press did. A 403 cannot_send (a read-only member) turns the controls into a note:
// the parent marks every managed agent read-only, as the server refuses them all alike.
import { useEffect, useId, useRef, useState } from "react";
import { ApiError, SignedOutError } from "./api";
import { t, useT } from "./i18n";

export type ManagedAction = "stop" | "pause" | "resume";

/** The refusal of a manager's control, in words written here. A 404 is an agent the member no longer manages. */
export function managedErrorText(e: unknown, name: string, what: ManagedAction): string {
  if (e instanceof ApiError) {
    if (e.code === "cannot_send") return t("managed.readOnly", { name });
    if (e.status === 404) return t("managed.notManaged", { name });
    if (e.code === "paused_by_owner") return t("managed.pausedByOwner", { name }); // f56e2bf: a manager can't resume an owner's pause
  }
  return t(`managed.err.${what}`, { name });
}

/** True for the refusal that makes the member read-only: the parent then shows every managed agent as read-only. */
export const isReadOnlyRefusal = (e: unknown) => e instanceof ApiError && e.status === 403 && e.code === "cannot_send";

export function ManagedControls({ agent, readOnly, onStop, onPause, onReadOnly, onSignedOut }: {
  agent: { readonly id: string; readonly name: string };
  /** The member can only read (canSend off, or a refusal seen): no controls, a note instead. */
  readOnly: boolean;
  /** Resolves to whether a turn was running, when the server says. */
  onStop: (agentId: string) => Promise<boolean | undefined>;
  /** Resolves to the agent's paused state after the press. */
  onPause: (agentId: string, on: boolean) => Promise<boolean>;
  onReadOnly: () => void;
  onSignedOut: () => void;
}) {
  const tr = useT();
  const [busy, setBusy] = useState<ManagedAction | undefined>(undefined);
  const busyNow = useRef(false); // a second press before the busy render does nothing
  const [done, setDone] = useState<string | undefined>(undefined);
  const [error, setError] = useState<{ what: ManagedAction; text: string } | undefined>(undefined);
  const labelId = useId(), errId = useId();
  // QA-1 of #1337 [automapal-orcie-fe-4]: when this press was refused as read-only, the pressed button goes away, so focus
  // moves to the note that replaced it instead of dropping to the page body. A note shown from the start takes no focus.
  const refusedHere = useRef(false);
  const note = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (readOnly && refusedHere.current) { refusedHere.current = false; note.current?.focus(); } }, [readOnly]);
  if (readOnly) return <p ref={note} tabIndex={-1} className="notice managed-controls read-only" role="note" data-testid="managed-read-only">{tr("managed.readOnly", { name: agent.name })}</p>;
  async function go(what: ManagedAction) {
    if (busyNow.current) return;
    busyNow.current = true; setBusy(what); setError(undefined); setDone(undefined);
    try {
      if (what === "stop") { const ran = await onStop(agent.id); setDone(ran === false ? tr("managed.done.idle", { name: agent.name }) : tr("managed.done.stop", { name: agent.name })); }
      else { const paused = await onPause(agent.id, what === "pause"); setDone(tr(paused ? "managed.done.paused" : "managed.done.resumed", { name: agent.name })); }
    } catch (e) {
      if (e instanceof SignedOutError) { onSignedOut(); return; }
      if (isReadOnlyRefusal(e)) { refusedHere.current = true; onReadOnly(); return; }
      setError({ what, text: managedErrorText(e, agent.name, what) });
    } finally { busyNow.current = false; setBusy(undefined); }
  }
  const button = (what: ManagedAction) => (
    <button type="button" className="managed-btn" data-testid={`managed-${what}`} aria-disabled={busy !== undefined || undefined}
      aria-describedby={error?.what === what ? errId : undefined}
      // The name holds the shown word (WCAG 2.5.3) and says which agent it acts on.
      aria-label={tr("managed.aria", { verb: busy === what ? tr(`managed.busy.${what}`) : tr(`managed.${what}`), name: agent.name })}
      onClick={() => void go(what)}>{busy === what ? tr(`managed.busy.${what}`) : tr(`managed.${what}`)}</button>
  );
  return (
    <div className="managed-controls" role="group" aria-labelledby={labelId} data-testid="managed-controls">
      <span className="managed-label" id={labelId}>{tr("managed.heading", { name: agent.name })}</span>
      {button("stop")}{button("pause")}{button("resume")}
      <span className="managed-done" role="status" data-testid="managed-done">{done ?? ""}</span>
      {error ? <span className="error" role="alert" id={errId} data-testid="managed-error">{error.text}</span> : null}
    </div>
  );
}
