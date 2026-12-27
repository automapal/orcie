// Reminders and promises (web-ui-parity U7), owner only: what each agent promised and what it asked to be reminded of.
// Open promises come first, overdue ones marked; the owner can cancel a pending reminder. Adapted under D38 from the
// earlier Orcie reminders view: plain JSX and CSS classes only, notes and promise text shown as text.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useFocusOnOpen } from "./focusOnOpen";
import { useFocusAfter, type FocusTo } from "./focusAfter";
import { ApiError, SignedOutError, type Api } from "./api";
import type { PromiseView, ReminderView } from "./contract";
import { orgOptions } from "./OrgTreeList";
import { forbiddenText } from "./notEncrypted";
import { t, useT } from "./i18n";
import { formatDate } from "./i18n/dates";

/** `org` (the manager) puts the agent filter in the org chart's order, indented. */
export interface PlanAgent { readonly id: string; readonly name: string; readonly org?: { readonly manager?: unknown } | undefined }

/** "in 5 min", "in 3 h", "tomorrow 09:00", or a date; past times read "5 min ago". */
export function when(iso: string, now: number = Date.now()): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "";
  const d = ms - now;
  const m = Math.round(Math.abs(d) / 60_000);
  const span = m < 1 ? t("reminders.span.underMinute") : m < 60 ? t("reminders.span.min", { count: m }) : m < 48 * 60 ? t("reminders.span.h", { count: Math.round(m / 60) }) : t("reminders.span.days", { count: Math.round(m / 1440) });
  return d >= 0 ? t("reminders.in", { span }) : t("reminders.ago", { span });
}

const at = (iso: string) => formatDate(iso, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

function cancelErrorText(e: unknown): string {
  if (e instanceof ApiError && e.status === 404) return t("reminders.err.gone");
  if (e instanceof ApiError && (e.status === 403 || e.status === 401)) return forbiddenText(e);
  return t("reminders.err.cancel");
}

/** How a finished promise or reminder ended ("done", "fired", "cancelled"), with when if known. */
function ended(state: "done" | "fired" | "cancelled", endedAt: string | undefined): string {
  return endedAt ? t(`reminders.ended.${state}.at`, { at: at(endedAt) }) : t(`reminders.ended.${state}`);
}

export function RemindersPage({ api, agents, agentId, onPickAgent, onSignedOut, onBack }: {
  api: Api; agents: readonly PlanAgent[];
  /** Show one agent only; undefined for everyone. */
  agentId?: string | undefined;
  onPickAgent: (agentId: string | undefined) => void;
  onSignedOut: () => void;
  onBack?: (() => void) | undefined;
}) {
  const titleRef = useFocusOnOpen(); // #463: the title takes focus when the page opens
  const tr = useT();
  const [all, setAll] = useState(false);
  const [reminders, setReminders] = useState<ReminderView[]>([]);
  const [promises, setPromises] = useState<PromiseView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | undefined>(undefined);
  const [confirming, setConfirming] = useState<string | undefined>(undefined);
  // Reminders a11y [automapal-orcie-fe]: while "Cancel it" runs, the question stays up with its buttons aria-disabled, so focus
  // stays on "Cancel it" instead of falling to the page, and a second press (or Escape, or Keep) does nothing until it ends.
  const [cancelling, setCancelling] = useState(false);
  const cancellingRef = useRef(false);
  const [done, setDone] = useState<string | undefined>(undefined);
  // #250 [automapal-orcie-frontend]: after a refused cancel, focus is back on that row's "Cancel…"; it is described by the
  // refusal too, so moving back to it later still says why.
  const [refused, setRefused] = useState<string | undefined>(undefined);
  const ids = useId();
  const noteId = (id: string) => `${ids}-note-${id}`;
  const name = (id: string) => agents.find((a) => a.id === id)?.name ?? id;

  const load = useCallback(async () => {
    setLoading(true); setError(undefined); setRefused(undefined); // lead's 1217 nit: a later load error doesn't describe that row
    try {
      const q = { ...(agentId ? { agentId } : {}), all };
      const [r, p] = await Promise.all([api.reminders(q), api.promises(q)]);
      setReminders(r); setPromises(p);
    } catch (e) {
      if (e instanceof SignedOutError) { onSignedOut(); return; }
      setError(t("reminders.err.load"));
    } finally { setLoading(false); }
  }, [api, agentId, all, onSignedOut]);
  useEffect(() => { void load(); }, [load]);

  // Tasks a11y [automapal-orcie-fe-3]: "Cancel…" and the question's two buttons replace each other, so focus fell to the page
  // each time. Asking moves focus to "Cancel it", Keep (or Escape) puts it back on "Cancel…", and once cancelled it goes to the
  // title (the row has gone); on a refusal it goes back to the row's "Cancel…".
  const focusAfter = useFocusAfter();
  const inRow = (id: string, testid: string): FocusTo => ({ testid, row: id, rowTestid: "reminder-row", rowAttr: "id" });
  function ask(id: string) { setConfirming(id); focusAfter(inRow(id, "reminder-cancel-confirm")); }
  function keep(id: string) { if (cancellingRef.current) return; setConfirming(undefined); focusAfter(inRow(id, "reminder-cancel")); }
  // Reminders a11y [automapal-orcie-fe-3] (lead #333): each row's "Cancel…", "Cancel it" and "Keep" read the same in every row;
  // they are described by the row's note. Once cancelled, the row goes and focus moves to the title, so a status line says which
  // reminder was cancelled (it is always there, so a screen reader hears it change).
  async function cancel(id: string) {
    if (cancellingRef.current) return;
    cancellingRef.current = true; setCancelling(true); setError(undefined); setDone(undefined); setRefused(undefined);
    const note = reminders.find((r) => r.id === id)?.note ?? "";
    try { await api.cancelReminder(id); await load(); setConfirming(undefined); setDone(note); focusAfter({ testid: "reminders-title" }); }
    catch (e) {
      setConfirming(undefined);
      if (e instanceof SignedOutError) { onSignedOut(); return; }
      setError(cancelErrorText(e)); setRefused(id); focusAfter(inRow(id, "reminder-cancel"));
    } finally { cancellingRef.current = false; setCancelling(false); }
  }

  const overdue = promises.filter((p) => p.overdue).length;
  const showAgent = agentId === undefined;
  return (
    <section className="admin plans-page" data-testid="reminders-page" aria-label={tr("agent.menu.reminders")}>
      <h1 className="org-title" ref={titleRef} tabIndex={-1} data-testid="reminders-title">
        {onBack ? <button type="button" className="back" data-testid="back" onClick={onBack} aria-label={tr("gs.back")}>‹</button> : null}
        {tr("agent.menu.reminders")}
      </h1>
      <p className="admin-sub page-lead">{tr("reminders.lead")}</p>
      <div className="plans-filters">
        <label>{tr("reminders.agent")}
          <select data-testid="plans-agent" value={agentId ?? ""} onChange={(e) => onPickAgent(e.target.value || undefined)}>
            <option value="">{tr("reminders.allAgents")}</option>
            {orgOptions(agents).map((o) => <option key={o.agent.id} value={o.agent.id}>{o.label}</option>)}
          </select>
        </label>
        <label className="check"><input type="checkbox" data-testid="plans-all" checked={all} onChange={(e) => setAll(e.target.checked)} /> {tr("reminders.showFinished")}</label>
      </div>
      {error ? <p className="error" role="alert" id={`${ids}-error`} data-testid="plans-error">{error}</p> : null}
      <p className="sr-only" role="status" data-testid="reminders-status">{done !== undefined ? tr("reminders.cancelled", { note: done }) : ""}</p>

      <h2>{tr("reminders.promises")} {overdue > 0 ? <span className="tag overdue-tag" data-testid="overdue-count">{tr("reminders.overdueCount", { count: overdue })}</span> : null}</h2>
      {!loading && promises.length === 0 ? <p className="admin-note" data-testid="promises-empty">{all ? tr("reminders.promises.none") : tr("reminders.promises.noneOpen")}</p> : null}
      <ul className="plans-list">
        {promises.map((p) => (
          <li key={p.id} className={`plans-row${p.overdue ? " overdue" : ""}${p.state !== "open" ? " ended" : ""}`} data-testid="promise-row" data-state={p.state} data-overdue={p.overdue ? "true" : "false"}>
            <span className="plans-text">
              <b>{p.text}</b>
              <small>
                {showAgent ? `${name(p.agentId)} · ` : ""}
                {p.state === "open" ? (p.dueAt ? tr(p.overdue ? "reminders.wasDue" : "reminders.due", { at: at(p.dueAt), when: when(p.dueAt) }) : tr("reminders.noDue")) : ended(p.state, p.endedAt)}
              </small>
            </span>
            {p.overdue ? <span className="tag overdue-tag">{tr("reminders.overdue")}</span> : null}
          </li>
        ))}
      </ul>

      <h2>{tr("side.reminders")}</h2>
      {!loading && reminders.length === 0 ? <p className="admin-note" data-testid="reminders-empty">{all ? tr("reminders.none") : tr("reminders.noneWaiting")}</p> : null}
      <ul className="plans-list">
        {reminders.map((r) => (
          <li key={r.id} className={`plans-row${r.state !== "pending" ? " ended" : ""}`} data-testid="reminder-row" data-id={r.id} data-state={r.state}>
            <span className="plans-text">
              <b id={noteId(r.id)}>{r.note}</b>
              <small>
                {showAgent ? `${name(r.agentId)} · ` : ""}
                {r.state === "pending" ? `${at(r.dueAt)} (${when(r.dueAt)})` : ended(r.state, r.endedAt)}
              </small>
            </span>
            {r.state === "pending" ? (
              confirming === r.id ? (
                <span className="plans-actions" onKeyDown={(e) => { if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); keep(r.id); } }}>
                  <button type="button" className="danger" data-testid="reminder-cancel-confirm" aria-disabled={cancelling} aria-describedby={noteId(r.id)} onClick={() => void cancel(r.id)}>{tr("reminders.cancelIt")}</button>
                  <button type="button" data-testid="reminder-cancel-keep" aria-disabled={cancelling} aria-describedby={noteId(r.id)} onClick={() => keep(r.id)}>{tr("reminders.keep")}</button>
                </span>
              ) : <button type="button" data-testid="reminder-cancel" aria-describedby={error && refused === r.id ? `${noteId(r.id)} ${ids}-error` : noteId(r.id)} onClick={() => ask(r.id)}>{tr("reminders.cancelAsk")}</button>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
