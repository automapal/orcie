// C4 r2: joining a shared room by Orcie identifier. Guest: a form (Settings → Other Orcies) that asks another Orcie to let this one
// into a room. Host: the waiting invites and applications (Needs you), each with Accept and Decline. Plain JSX, text only.
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ApiError, SignedOutError, type Api, type PendingRoomRequest } from "./api";
import { useT, t } from "./i18n";
import { tryAgainText } from "./notEncrypted";
import { until } from "./relativeTime";
import { useFocusAfter } from "./focusAfter";

/** 403 `2fa_required` means "verify your two-step code": the app's two-step screen takes over, so no refusal line is left behind. */
const twoStep = (e: unknown) => e instanceof ApiError && e.code === "2fa_required";

export function roomApplyErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "bad_identifier") return t("roomApply.err.bad");
    if (e.code === "rate_limited") return t("roomApply.err.perDay");
    if (e.code === "pending_full") return t("roomApply.err.total");
    if (e.code === "pending_not_found") return t("roomPending.gone");
  }
  return tryAgainText(e);
}

/** C4 §3 consent text. An invite names the host's claimed org list and says it is only a claim; an application says who will see the room. */
export function consentText(r: PendingRoomRequest): string {
  const who = r.org ?? r.identifier;
  if (r.kind === "apply") return t("roomPending.consentApply", { who });
  // #198 [automapal-orcie-fe-4]: the list joins the language's way ("Acme, Beta" / "Acme、Beta"), not a bare ", " in Chinese.
  const orgs = (Array.isArray(r.orgs) ? r.orgs : []).filter((o) => typeof o === "string" && o !== "");
  return orgs.length > 0 ? t("roomPending.consentInvite", { orgs: orgs.join(t("roomPending.orgSep")) }) : t("roomPending.consentInviteNone", { who });
}

export function RoomApplyForm({ api, onSignedOut }: { api: Api; onSignedOut: () => void }) {
  const tr = useT();
  const [identifier, setIdentifier] = useState("");
  const [roomId, setRoomId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ readonly text: string; readonly badId: boolean } | undefined>(undefined);
  const [sent, setSent] = useState(false);
  // #209 [automapal-orcie-frontend]: a refusal is tied to the boxes (aria-describedby), and a bad identifier marks that box invalid.
  const errorId = `${useId()}-error`;
  // #198 [automapal-orcie-fe-4]: Send is disabled while sending, so focus fell to the page. After a send the cleared form starts
  // again at the first box; after a refusal focus goes back to Send.
  const box = useRef<HTMLFormElement>(null);
  const focusAfter = useFocusAfter(box);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true); setError(undefined); setSent(false);
    try { await api.applyToRoom(identifier.trim(), roomId.trim()); focusAfter({ testid: "room-apply-identifier" }); setSent(true); setIdentifier(""); setRoomId(""); }
    catch (err) { focusAfter({ testid: "room-apply-send" }); if (err instanceof SignedOutError) onSignedOut(); else if (!twoStep(err)) setError({ text: roomApplyErrorText(err), badId: err instanceof ApiError && err.code === "bad_identifier" }); }
    finally { setBusy(false); }
  }
  return (
    <form className="invite-form" data-testid="room-apply-form" ref={box} onSubmit={(e) => void submit(e)}>
      <h3 className="room-apply-heading">{tr("roomApply.heading")}</h3>
      <label htmlFor="room-apply-identifier">{tr("roomApply.identifier")}</label>
      <input id="room-apply-identifier" data-testid="room-apply-identifier" value={identifier} autoComplete="off" autoCapitalize="none" spellCheck={false}
        aria-invalid={error?.badId || undefined} aria-describedby={error ? errorId : undefined}
        onChange={(e) => { setIdentifier(e.target.value); setError(undefined); setSent(false); }} />
      <label htmlFor="room-apply-room">{tr("roomApply.room")}</label>
      <input id="room-apply-room" data-testid="room-apply-room" value={roomId} autoComplete="off" autoCapitalize="none" spellCheck={false}
        aria-describedby={error ? errorId : undefined}
        onChange={(e) => { setRoomId(e.target.value); setError(undefined); setSent(false); }} />
      <div className="row">
        <button type="submit" className="primary" data-testid="room-apply-send" disabled={busy || identifier.trim() === "" || roomId.trim() === ""}>{busy ? tr("roomApply.sending") : tr("roomApply.send")}</button>
      </div>
      {/* #209: the live region stays in the page so "sent" is read out when it is filled in. */}
      <div role="status">{sent ? <p className="admin-ok" data-testid="room-apply-sent">{tr("roomApply.sent")}</p> : null}</div>
      {error ? <p className="error" role="alert" id={errorId} data-testid="room-apply-error">{error.text}</p> : null}
    </form>
  );
}

/** Needs you: invites and applications waiting for this owner. Renders nothing when there are none or the server has no such route. */
export function PendingRoomRequests({ api, changes = 0, pollMs = 0, onCount, onSignedOut }: { api: Api; changes?: number; pollMs?: number; onCount?: (n: number) => void; onSignedOut: () => void }) {
  const tr = useT();
  const [rows, setRows] = useState<readonly PendingRoomRequest[]>([]);
  const [busy, setBusy] = useState<{ id: number; accept: boolean } | undefined>(undefined);
  const [error, setError] = useState<{ id: number; text: string } | undefined>(undefined);
  const focusAfter = useFocusAfter();
  const errIds = useId();
  const load = useCallback(async () => {
    try { setRows((await api.pendingRoomRequests()) ?? []); }
    catch (e) { if (e instanceof SignedOutError) onSignedOut(); }
  }, [api, onSignedOut]);
  useEffect(() => { void load(); }, [load, changes]);
  useEffect(() => {
    if (pollMs <= 0) return;
    const i = setInterval(() => { void load(); }, pollMs);
    return () => clearInterval(i);
  }, [load, pollMs]);
  useEffect(() => { onCount?.(rows.length); }, [rows.length, onCount]);
  async function answer(r: PendingRoomRequest, accept: boolean) {
    // #198 [automapal-orcie-fe-4]: both buttons are disabled while answering and the row goes once answered, so focus fell to the
    // page. An answered row hands focus to the next row's Accept (the previous one's for the last row); a refusal keeps it on the
    // button pressed.
    const i = rows.findIndex((x) => x.id === r.id);
    const near = rows[i + 1] ?? rows[i - 1];
    // #190 [automapal-orcie-frontend]: the last row's answer removes the whole section; focus goes to the selected Needs tab (its Open tab).
    const gone = () => focusAfter(near ? { testid: "room-pending-accept", row: String(near.id), rowTestid: "room-pending-row", rowAttr: "id" }
      : { testid: "needs-tab", row: "open", rowTestid: "needs-tab", rowAttr: "tab" });
    setBusy({ id: r.id, accept }); setError(undefined);
    try { await api.answerRoomRequest(r.id, accept); gone(); await load(); }
    catch (e) {
      if (e instanceof SignedOutError) onSignedOut();
      else if (e instanceof ApiError && e.code === "pending_not_found") { gone(); await load(); }
      else {
        focusAfter({ testid: accept ? "room-pending-accept" : "room-pending-decline", row: String(r.id), rowTestid: "room-pending-row", rowAttr: "id" });
        if (!twoStep(e)) setError({ id: r.id, text: roomApplyErrorText(e) });
      }
    } finally { setBusy(undefined); }
  }
  /** #198: a valid future expiry shows in words ("in 7 days"); a missing or past one is left out. Numbers are epoch ms. */
  const expiresIn = (v: string | number): string | undefined => {
    const ms = typeof v === "number" ? v : Date.parse(v);
    if (!Number.isFinite(ms) || ms <= Date.now()) return undefined;
    const words = until(new Date(ms).toISOString());
    return words === "" ? undefined : words;
  };
  if (rows.length === 0) return null;
  return (
    <section className="invite-section" data-testid="room-pending" aria-label={tr("roomPending.label")}>
      <ul className="invite-list">
        {rows.map((r) => {
          const untilText = expiresIn(r.expiresAt);
          const mine = busy?.id === r.id;
          // #209: a refusal on this row is read with its Accept and Decline, where focus is left.
          const why = error?.id === r.id ? `${errIds}-${r.id}` : undefined;
          return (
            <li key={r.id} className="invite-card" data-testid="room-pending-row" data-id={r.id} data-kind={r.kind}>
              <p>{tr(r.kind === "apply" ? "roomPending.apply" : "roomPending.invite", { who: r.org ? `${r.org} (${r.identifier})` : r.identifier, room: r.title ?? r.roomId })}</p>
              <p className="admin-sub" data-testid="room-pending-consent">{consentText(r)}</p>
              {r.paired === false ? <p className="admin-sub" data-testid="room-pending-pairs">{tr("roomPending.pairs", { org: r.org ?? r.identifier })}</p> : null}
              {untilText ? <p className="admin-sub" data-testid="room-pending-expires">{tr("roomPending.expires", { when: untilText })}</p> : null}
              {r.fingerprint ? (
                <div data-testid="room-pending-fingerprint">
                  <p className="admin-sub">{tr("roomPending.fingerprint", { name: r.org ?? r.identifier })}</p>
                  <p className="room-pending-fp">{r.fingerprint}</p>
                </div>
              ) : null}
              <div className="row">
                <button type="button" className="primary" data-testid="room-pending-accept" disabled={mine} aria-busy={busy?.id === r.id && busy.accept} aria-describedby={why}
                  onClick={() => void answer(r, true)}>{mine && busy.accept ? tr("roomPending.accepting") : tr("roomPending.accept")}</button>
                <button type="button" data-testid="room-pending-decline" disabled={mine} aria-busy={busy?.id === r.id && !busy.accept} aria-describedby={why}
                  onClick={() => void answer(r, false)}>{mine && !busy.accept ? tr("roomPending.declining") : tr("roomPending.decline")}</button>
              </div>
              {error?.id === r.id ? <p className="error" role="alert" id={why} data-testid="room-pending-error">{error.text}</p> : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** The bell's count of room requests: read at load and again on every `room_pending` change, whether or not Needs you is open. */
export function useRoomRequestCount(api: Api, enabled: boolean, changes: number): [number, (n: number) => void] {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    Promise.resolve().then(() => api.pendingRoomRequests()).then((r) => { if (live) setCount((r ?? []).length); }).catch(() => undefined);
    return () => { live = false; };
  }, [api, enabled, changes]);
  return [count, setCount];
}
