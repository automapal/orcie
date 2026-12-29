// D78: people who signed in on the public address and are waiting to be let in. Shown on the Needs you page for the owner.
// Everything about them (name, email) is the person's own Google account text, so it is shown as plain text only. Approving opens
// a picker that starts with nothing ticked: the owner chooses each room and agent. The backend enforces what a member can reach;
// this page only asks for the right thing.
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { ApiError, SignedOutError, type Api } from "./api";
import type { AccessRequest } from "./contract";
import { GrantsPicker, useGrants } from "./GrantsPicker";
import { ago, until } from "./relativeTime";
import { t, useT } from "./i18n";
import { tryAgainText } from "./notEncrypted";
import { useFocusAfter } from "./focusAfter";

export function accessErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 409) return t("access.err.answered");
    if (e.status === 404) return t("access.err.gone");
    if (e.code === "bad_grants" || e.status === 400) return t("access.err.badGrants");
  }
  return tryAgainText(e);
}

export function AccessRequests({ api, rooms, changes, onCount, onSignedOut }: {
  api: Api;
  rooms: readonly { id: string; title: string }[];
  /** Bumps on every `access` stream event, so the list reloads. */
  changes: number;
  /** The number waiting, for the bell. */
  onCount: (waiting: number) => void;
  onSignedOut: () => void;
}) {
  const tr = useT();
  const [requests, setRequests] = useState<readonly AccessRequest[]>([]);
  const [full, setFull] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [loaded, setLoaded] = useState(false);
  // [automapal-orcie-fe-3] An answered card leaves the list: focus goes to the card now in its place (or the one before it),
  // and to the Needs you panel once none are left, never to the page.
  const focusAfter = useFocusAfter();
  const answered = useRef<number | undefined>(undefined);

  const load = useCallback(async () => {
    try {
      const r = await api.accessRequests();
      setRequests(r.requests); setFull(r.full); onCount(r.requests.length); setError(undefined);
      const at = answered.current;
      if (at !== undefined) {
        answered.current = undefined;
        const next = r.requests[Math.min(at, r.requests.length - 1)];
        focusAfter(next ? { testid: "access-approve", row: next.id, rowTestid: "access-card", rowAttr: "id" } : { testid: "needs-panel" });
      }
    } catch (e) {
      if (e instanceof SignedOutError) { onSignedOut(); return; }
      // Never a silent hide: a refused or missing route is shown, so the owner knows requests can't be listed here.
      if (e instanceof ApiError && (e.status === 403 || e.status === 404 || e.status === 501)) { setRequests([]); onCount(0); setError(t("access.err.unlisted")); }
      else setError(accessErrorText(e));
    } finally { setLoaded(true); }
  }, [api, onCount, onSignedOut, focusAfter]);
  useEffect(() => { void load(); }, [load, changes]);

  if (loaded && requests.length === 0 && !error && !full) return null;
  return (
    <section className="access-requests" data-testid="access-requests" aria-label={tr("access.title")}>
      <h2 className="plans-h">{tr("access.title")}</h2>
      {full ? <p className="admin-note" data-testid="access-full">{tr("access.full", { count: 20 })}</p> : null}
      {error ? <p className="error" role="alert" data-testid="access-error">{error}</p> : null}
      <ol className="needs-list">
        {requests.map((r, i) => <AccessCard key={r.id} r={r} api={api} rooms={rooms} reload={load} onAnswered={() => { answered.current = i; }} onSignedOut={onSignedOut} />)}
      </ol>
    </section>
  );
}

function AccessCard({ r, api, rooms, reload, onAnswered, onSignedOut }: {
  r: AccessRequest; api: Api; rooms: readonly { id: string; title: string }[];
  reload: () => Promise<void>; onAnswered: () => void; onSignedOut: () => void;
}) {
  const tr = useT();
  const [mode, setMode] = useState<"idle" | "approve" | "deny">("idle");
  // #1632 slice 3 [automapal-orcie-fe-2]: approving starts on the role the person's sign-in groups suggest.
  const grants = useGrants(r.suggestedRole ?? "viewer");
  const [busy, setBusy] = useState(false);
  // [automapal-orcie-fe-3] Busy buttons are aria-disabled, not disabled (a disabled button drops focus to the page, #858), so
  // this ref stops a second click while one runs.
  const busyRef = useRef(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const ids = useId();
  const nameId = `${ids}-name`, askId = `${ids}-ask`, errId = `${ids}-err`;
  // #251 [automapal-orcie-fe]: a failed answer is tied to the choices and the button it is about, not only announced.
  const errRef = error ? errId : undefined;
  const focusAfter = useFocusAfter();
  const inCard = (testid: string) => focusAfter({ testid, row: r.id, rowTestid: "access-card", rowAttr: "id" });

  async function run(f: () => Promise<unknown>) {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setError(undefined);
    try { await f(); onAnswered(); await reload(); }
    catch (e) { if (e instanceof SignedOutError) onSignedOut(); else setError(accessErrorText(e)); }
    finally { busyRef.current = false; setBusy(false); }
  }
  function approve() {
    void run(() => api.approveAccess(r.id, grants.body()));
  }
  function open(to: "approve" | "deny") {
    setMode(to);
    // The picker opens on the role chosen (read only to start, or what was picked before a Cancel: lead #317
    // [automapal-orcie-fe-3]); Deny opens on Cancel, the choice that costs nothing.
    inCard(to === "approve" ? `access-role-${grants.state.choice}` : "access-cancel");
  }
  function cancel() {
    if (busyRef.current) return;
    const from = mode;
    setMode("idle"); setError(undefined);
    inCard(from === "deny" ? "access-deny" : "access-approve");
  }
  function onKey(e: KeyboardEvent<HTMLElement>) {
    if (e.key !== "Escape") return;
    e.preventDefault(); e.stopPropagation();
    cancel();
  }
  return (
    <li className="req-card" data-testid="access-card" data-id={r.id}>
      <div className="req-head">
        <b data-testid="access-name" id={nameId}>{r.displayName}</b>
        <span className="req-meta"><span data-testid="access-email">{r.email}</span> · {tr("access.asked", { when: ago(r.requestedAt) })} · {tr("access.expires", { when: until(r.expiresAt) })}</span>
      </div>
      <p className="req-body">{tr("access.body")}</p>
      {r.suggestedRole ? <p className="req-body" data-testid="access-suggested-role">{tr("access.suggestedRole", { role: tr(r.suggestedRole === "member" ? "people.roles.role.member" : "people.roles.role.viewer") })}</p> : null}
      {/* Keyed so each opens as new buttons: unkeyed, React reused Deny…'s button as the Deny confirm, so focus (and a second
          Enter) landed on Deny. */}
      {mode === "approve" ? (
        <div key="approve" className="access-picker" data-testid="access-picker" role="group" aria-label={tr("access.pickerLabel", { name: r.displayName })} onKeyDown={onKey}>
          <GrantsPicker name={r.id} rooms={rooms} state={grants.state} onChange={grants.set} busy={busy} errorId={errRef} />
          <div className="req-options">
            <button type="button" className="primary" data-testid="access-approve-confirm" aria-disabled={busy} aria-describedby={errRef} onClick={approve}>{tr("access.approve")}</button>
            <button type="button" data-testid="access-cancel" aria-disabled={busy} onClick={cancel}>{tr("common.cancel")}</button>
          </div>
        </div>
      ) : mode === "deny" ? (
        <div key="deny" className="req-options" data-testid="access-deny-box" role="group" aria-labelledby={askId} onKeyDown={onKey}>
          <span id={askId}>{tr("access.denyAsk", { name: r.displayName, days: 7 })}</span>
          <button type="button" className="danger" data-testid="access-deny-confirm" aria-disabled={busy} aria-describedby={errRef} onClick={() => void run(() => api.denyAccess(r.id))}>{tr("access.deny")}</button>
          <button type="button" data-testid="access-cancel" aria-disabled={busy} onClick={cancel}>{tr("common.cancel")}</button>
        </div>
      ) : (
        <div key="idle" className="req-options">
          <button type="button" className="primary" data-testid="access-approve" aria-describedby={nameId} onClick={() => open("approve")}>{tr("access.approveAsk")}</button>
          <button type="button" className="danger" data-testid="access-deny" aria-describedby={nameId} onClick={() => open("deny")}>{tr("access.denyAskButton")}</button>
        </div>
      )}
      {error ? <p className="error" role="alert" data-testid="access-card-error" id={errId}>{error}</p> : null}
    </li>
  );
}
