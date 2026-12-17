// Reminders and promises (web-ui-parity U7), owner only: what each agent promised and what it asked to be reminded of.
// Open promises come first, overdue ones marked; the owner can cancel a pending reminder. Adapted under D38 from the
// earlier Orcie reminders view: plain JSX and CSS classes only, notes and promise text shown as text.
import { useCallback, useEffect, useState } from "react";
import { ApiError, SignedOutError, type Api } from "./api";
import type { PromiseView, ReminderView } from "./contract";
import { orgOptions } from "./OrgTreeList";
import { forbiddenText } from "./notEncrypted";

/** `org` (the manager) puts the agent filter in the org chart's order, indented. */
export interface PlanAgent { readonly id: string; readonly name: string; readonly org?: { readonly manager?: unknown } | undefined }

/** "in 5 min", "in 3 h", "tomorrow 09:00", or a date; past times read "5 min ago". */
export function when(iso: string, now: number = Date.now()): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const d = t - now;
  const m = Math.round(Math.abs(d) / 60_000);
  const span = m < 1 ? "under a minute" : m < 60 ? `${m} min` : m < 48 * 60 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} days`;
  return d >= 0 ? `in ${span}` : `${span} ago`;
}

const at = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

function cancelErrorText(e: unknown): string {
  if (e instanceof ApiError && e.status === 404) return "That reminder already fired or was cancelled.";
  if (e instanceof ApiError && (e.status === 403 || e.status === 401)) return forbiddenText(e);
  return "Could not cancel the reminder. Try again.";
}

export function RemindersPage({ api, agents, agentId, onPickAgent, onSignedOut, onBack }: {
  api: Api; agents: readonly PlanAgent[];
  /** Show one agent only; undefined for everyone. */
  agentId?: string | undefined;
  onPickAgent: (agentId: string | undefined) => void;
  onSignedOut: () => void;
  onBack?: (() => void) | undefined;
}) {
  const [all, setAll] = useState(false);
  const [reminders, setReminders] = useState<ReminderView[]>([]);
  const [promises, setPromises] = useState<PromiseView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | undefined>(undefined);
  const [confirming, setConfirming] = useState<string | undefined>(undefined);
  const name = (id: string) => agents.find((a) => a.id === id)?.name ?? id;

  const load = useCallback(async () => {
    setLoading(true); setError(undefined);
    try {
      const q = { ...(agentId ? { agentId } : {}), all };
      const [r, p] = await Promise.all([api.reminders(q), api.promises(q)]);
      setReminders(r); setPromises(p);
    } catch (e) {
      if (e instanceof SignedOutError) { onSignedOut(); return; }
      setError("Could not load reminders and promises. Try again.");
    } finally { setLoading(false); }
  }, [api, agentId, all, onSignedOut]);
  useEffect(() => { void load(); }, [load]);

  async function cancel(id: string) {
    setConfirming(undefined); setError(undefined);
    try { await api.cancelReminder(id); await load(); }
    catch (e) { if (e instanceof SignedOutError) { onSignedOut(); return; } setError(cancelErrorText(e)); }
  }

  const overdue = promises.filter((p) => p.overdue).length;
  const showAgent = agentId === undefined;
  return (
    <section className="admin plans-page" data-testid="reminders-page" aria-label="Reminders and promises">
      <h1 className="org-title">
        {onBack ? <button type="button" className="back" data-testid="back" onClick={onBack} aria-label="Back to conversations">‹</button> : null}
        Reminders and promises
      </h1>
      <p className="admin-sub page-lead">What your agents promised to do, and what they asked to be reminded of. Agents set these themselves; you can cancel a reminder.</p>
      <div className="plans-filters">
        <label>Agent
          <select data-testid="plans-agent" value={agentId ?? ""} onChange={(e) => onPickAgent(e.target.value || undefined)}>
            <option value="">All agents</option>
            {orgOptions(agents).map((o) => <option key={o.agent.id} value={o.agent.id}>{o.label}</option>)}
          </select>
        </label>
        <label className="check"><input type="checkbox" data-testid="plans-all" checked={all} onChange={(e) => setAll(e.target.checked)} /> Show finished ones too</label>
      </div>
      {error ? <p className="error" role="alert" data-testid="plans-error">{error}</p> : null}

      <h2>Promises {overdue > 0 ? <span className="tag overdue-tag" data-testid="overdue-count">{overdue} overdue</span> : null}</h2>
      {!loading && promises.length === 0 ? <p className="admin-note" data-testid="promises-empty">{all ? "No promises yet." : "No open promises."}</p> : null}
      <ul className="plans-list">
        {promises.map((p) => (
          <li key={p.id} className={`plans-row${p.overdue ? " overdue" : ""}${p.state !== "open" ? " ended" : ""}`} data-testid="promise-row" data-state={p.state} data-overdue={p.overdue ? "true" : "false"}>
            <span className="plans-text">
              <b>{p.text}</b>
              <small>
                {showAgent ? `${name(p.agentId)} · ` : ""}
                {p.state === "open" ? (p.dueAt ? `${p.overdue ? "was due" : "due"} ${at(p.dueAt)} (${when(p.dueAt)})` : "no due date") : `${p.state === "done" ? "done" : "cancelled"}${p.endedAt ? ` ${at(p.endedAt)}` : ""}`}
              </small>
            </span>
            {p.overdue ? <span className="tag overdue-tag">Overdue</span> : null}
          </li>
        ))}
      </ul>

      <h2>Reminders</h2>
      {!loading && reminders.length === 0 ? <p className="admin-note" data-testid="reminders-empty">{all ? "No reminders yet." : "No reminders waiting."}</p> : null}
      <ul className="plans-list">
        {reminders.map((r) => (
          <li key={r.id} className={`plans-row${r.state !== "pending" ? " ended" : ""}`} data-testid="reminder-row" data-state={r.state}>
            <span className="plans-text">
              <b>{r.note}</b>
              <small>
                {showAgent ? `${name(r.agentId)} · ` : ""}
                {r.state === "pending" ? `${at(r.dueAt)} (${when(r.dueAt)})` : `${r.state}${r.endedAt ? ` ${at(r.endedAt)}` : ""}`}
              </small>
            </span>
            {r.state === "pending" ? (
              confirming === r.id ? (
                <span className="plans-actions">
                  <button type="button" className="danger" data-testid="reminder-cancel-confirm" onClick={() => void cancel(r.id)}>Cancel it</button>
                  <button type="button" data-testid="reminder-cancel-keep" onClick={() => setConfirming(undefined)}>Keep</button>
                </span>
              ) : <button type="button" data-testid="reminder-cancel" onClick={() => setConfirming(r.id)}>Cancel…</button>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
