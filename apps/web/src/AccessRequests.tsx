// D78: people who signed in on the public address and are waiting to be let in. Shown on the Needs you page for the owner.
// Everything about them (name, email) is the person's own Google account text, so it is shown as plain text only. Approving opens
// a picker that starts with nothing ticked: the owner chooses each room and agent. The backend enforces what a member can reach;
// this page only asks for the right thing.
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, SignedOutError, type Api } from "./api";
import type { AccessRequest } from "./contract";
import { GrantsPicker, useGrants } from "./GrantsPicker";
import { ago, until } from "./relativeTime";
import { t, useT } from "./i18n";
import { tryAgainText } from "./notEncrypted";
import { useFocusAfter, type FocusTo } from "./focusAfter";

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
  // #286 [automapal-orcie-fe-2]: once an answered card goes, focus moves to the next card's Approve, never the page.
  const focusAfter = useFocusAfter();
  const before = useRef<readonly AccessRequest[]>([]);
  before.current = requests;

  const load = useCallback(async (answered?: string) => {
    try {
      const r = await api.accessRequests();
      if (answered !== undefined) focusAfter(afterAnswer(answered, before.current, r.requests));
      setRequests(r.requests); setFull(r.full); onCount(r.requests.length); setError(undefined);
    } catch (e) {
      if (e instanceof SignedOutError) { onSignedOut(); return; }
      // Never a silent hide: a refused or missing route is shown, so the owner knows requests can't be listed here.
      if (e instanceof ApiError && (e.status === 403 || e.status === 404 || e.status === 501)) { setRequests([]); onCount(0); setError(t("access.err.unlisted")); }
      else setError(accessErrorText(e));
    } finally { setLoaded(true); }
  }, [api, onCount, onSignedOut]); // eslint-disable-line react-hooks/exhaustive-deps -- focusAfter only sets a ref
  useEffect(() => { void load(); }, [load, changes]);

  if (loaded && requests.length === 0 && !error && !full) return null;
  return (
    <section className="access-requests" data-testid="access-requests" aria-label={tr("access.title")}>
      <h2 className="plans-h">{tr("access.title")}</h2>
      {full ? <p className="admin-note" data-testid="access-full">{tr("access.full", { count: 20 })}</p> : null}
      {error ? <p className="error" role="alert" data-testid="access-error">{error}</p> : null}
      <ol className="needs-list">
        {requests.map((r) => <AccessCard key={r.id} r={r} api={api} rooms={rooms} reload={load} onSignedOut={onSignedOut} />)}
      </ol>
    </section>
  );
}

/** The card after the answered one (or the one before it, if it was last); with none left, the Open tab of Needs you. */
export function afterAnswer(id: string, before: readonly AccessRequest[], now: readonly AccessRequest[]): FocusTo {
  const left = now.filter((x) => x.id !== id);
  const at = before.findIndex((x) => x.id === id);
  const after = new Set(before.slice(at + 1).map((x) => x.id));
  const next = left.find((x) => after.has(x.id)) ?? left.at(-1);
  return next ? { testid: "access-approve", row: next.id, rowTestid: "access-card", rowAttr: "id" } : { testid: "needs-tab", row: "open", rowTestid: "needs-tab", rowAttr: "tab" };
}

function AccessCard({ r, api, rooms, reload, onSignedOut }: {
  r: AccessRequest; api: Api; rooms: readonly { id: string; title: string }[];
  reload: (answered?: string) => Promise<void>; onSignedOut: () => void;
}) {
  const tr = useT();
  const focusAfter = useFocusAfter();
  const here = (testid: string) => ({ testid, row: r.id, rowTestid: "access-card", rowAttr: "id" });
  const open = (m: "idle" | "approve" | "deny", to: string) => { setMode(m); focusAfter(here(to)); };
  const [mode, setMode] = useState<"idle" | "approve" | "deny">("idle");
  const grants = useGrants();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  async function run(f: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true); setError(undefined);
    try { await f(); await reload(r.id); }
    catch (e) { if (e instanceof SignedOutError) onSignedOut(); else setError(accessErrorText(e)); }
    finally { setBusy(false); }
  }
  function approve() {
    void run(() => api.approveAccess(r.id, grants.body()));
  }
  return (
    <li className="req-card" data-testid="access-card" data-id={r.id}>
      <div className="req-head">
        <b data-testid="access-name">{r.displayName}</b>
        <span className="req-meta"><span data-testid="access-email">{r.email}</span> · {tr("access.asked", { when: ago(r.requestedAt) })} · {tr("access.expires", { when: until(r.expiresAt) })}</span>
      </div>
      <p className="req-body">{tr("access.body")}</p>
      {mode === "approve" ? (
        <div className="access-picker" data-testid="access-picker">
          <GrantsPicker name={r.id} rooms={rooms} state={grants.state} onChange={grants.set} />
          <div className="req-options">
            <button type="button" className="primary" data-testid="access-approve-confirm" aria-disabled={busy} onClick={approve}>{tr("access.approve")}</button>
            <button type="button" data-testid="access-cancel" disabled={busy} onClick={() => open("idle", "access-approve")}>{tr("common.cancel")}</button>
          </div>
        </div>
      ) : mode === "deny" ? (
        <div key="deny" className="req-options" data-testid="access-deny-box">
          <span>{tr("access.denyAsk", { name: r.displayName, days: 7 })}</span>
          <button type="button" className="danger" data-testid="access-deny-confirm" aria-disabled={busy} onClick={() => void run(() => api.denyAccess(r.id))}>{tr("access.deny")}</button>
          <button type="button" data-testid="access-cancel" disabled={busy} onClick={() => open("idle", "access-deny")}>{tr("common.cancel")}</button>
        </div>
      ) : (
        // #286 [automapal-orcie-fe-2]: keyed, so React never turns the focused Deny… into the Deny that confirms.
        <div key="idle" className="req-options">
          <button type="button" className="primary" data-testid="access-approve" disabled={busy} onClick={() => open("approve", "access-role-viewer")}>{tr("access.approveAsk")}</button>
          <button type="button" className="danger" data-testid="access-deny" disabled={busy} onClick={() => open("deny", "access-cancel")}>{tr("access.denyAskButton")}</button>
        </div>
      )}
      {error ? <p className="error" role="alert" data-testid="access-card-error">{error}</p> : null}
    </li>
  );
}
