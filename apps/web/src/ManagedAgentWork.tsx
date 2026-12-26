// #1317 [automapal-orcie-frontend]: D125, what a member who manages an agent reads of its work (be-3's #1372 and #1390): its
// tasks, open promises and waiting reminders, recent tool calls and usage, all for this one agent. The only thing they may do is
// Cancel a task; adding, approving and retrying tasks, and cancelling reminders, stay the owner's. A member who cannot post sees
// it all read-only, as does one whose Cancel the server refused with 403 cannot_send. Every word comes from the catalogs.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ApiError, SignedOutError, type Api, type UsageLine } from "./api";
import { TASK_LIMITS, USAGE_RANGES, type ActivityEntry, type PromiseView, type ReminderView, type TaskView, type UsageRange } from "./contract";
import { taskActions, taskLabel } from "./TasksPage";
import { when } from "./RemindersPage";
import { duration } from "./ActivityFeed";
import { costText, totalTokensText, USAGE_TEXT } from "./UsageSection";
import { isCannotSend } from "./ProfileHistory";
import { forbiddenText } from "./notEncrypted";
import { useFocusAfter, type FocusTo } from "./focusAfter";
import { ago } from "./relativeTime";
import { t, useT } from "./i18n";
import { formatDate, FULL } from "./i18n/dates";

const at = (iso: string) => formatDate(iso, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
/** Recent tool calls only: the owner's Audit page keeps the full feed. */
const ACTIVITY_LIMIT = 20;

function cancelErrorText(e: unknown): string {
  if (e instanceof ApiError && e.status === 404) return t("tasks.err.gone");
  if (e instanceof ApiError && (e.status === 403 || e.status === 401)) return forbiddenText(e);
  return t("tasks.err.generic");
}

/** A tool call's end in words; a call with no end yet is not guessed at (running or cut off by a restart). */
function activityOutcome(e: ActivityEntry): string {
  if (e.endedAt === undefined) return t("managed.work.activity.noEnd");
  if (e.ok === true) return t("activity.state.ok");
  if (e.exitCode !== undefined) return t("activity.exitCode", { code: e.exitCode });
  if (e.signal !== undefined) return t("activity.signal", { signal: e.signal });
  return t("activity.state.failed");
}

export function ManagedAgentWork({ api, agentId, name, readOnly = false, onSignedOut }: {
  api: Api; agentId: string; name: string;
  /** The member cannot post (canSend false): no Cancel is offered, the page says why. */
  readOnly?: boolean;
  onSignedOut: () => void;
}) {
  return (
    <>
      <ManagedTasks api={api} agentId={agentId} name={name} readOnly={readOnly} onSignedOut={onSignedOut} />
      <ManagedPlans api={api} agentId={agentId} onSignedOut={onSignedOut} />
      <ManagedActivity api={api} agentId={agentId} onSignedOut={onSignedOut} />
      <ManagedUsage api={api} agentId={agentId} name={name} onSignedOut={onSignedOut} />
    </>
  );
}

function ManagedTasks({ api, agentId, name, readOnly, onSignedOut }: { api: Api; agentId: string; name: string; readOnly: boolean; onSignedOut: () => void }) {
  const tr = useT();
  const ids = useId();
  const root = useRef<HTMLElement>(null);
  const focusAfter = useFocusAfter(root);
  const [tasks, setTasks] = useState<TaskView[] | null | undefined>(null); // null loading; undefined failed
  const [error, setError] = useState<string | undefined>(undefined);
  const [refused, setRefused] = useState<string | undefined>(undefined);
  const [refusedSend, setRefusedSend] = useState(false);
  const [did, setDid] = useState("");
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false); // Cancel is aria-disabled while busy (#858), so this stops a second press
  const viewOnly = readOnly || refusedSend;
  const titleId = (id: string) => `${ids}-t-${id}`;
  const errorId = `${ids}-error`;

  const load = useCallback(async (): Promise<TaskView[] | undefined> => {
    try { const list = await api.tasks({ agentId }); setTasks(list); return list; }
    catch (e) { if (e instanceof SignedOutError) { onSignedOut(); return undefined; } setTasks(undefined); return undefined; }
  }, [api, agentId, onSignedOut]);
  useEffect(() => { void load(); }, [load]);

  const cancelBtn = (id: string): FocusTo => ({ testid: "task-cancel", row: id, rowTestid: "task-row", rowAttr: "id" });
  async function cancel(id: string) {
    if (busyRef.current || viewOnly) return;
    busyRef.current = true; setBusy(true); setError(undefined); setRefused(undefined); setDid("");
    const title = tasks?.find((x) => x.id === id)?.title ?? "";
    try {
      await api.taskAction(id, "cancel");
      setDid(t("tasks.did.cancel", { title }));
      await load();
      focusAfter({ testid: "managed-tasks-title" });
    } catch (e) {
      if (e instanceof SignedOutError) { onSignedOut(); return; }
      if (isCannotSend(e)) { setRefusedSend(true); focusAfter({ testid: "managed-tasks-readonly" }); return; }
      setError(cancelErrorText(e)); setRefused(id);
      focusAfter(cancelBtn(id));
    } finally { busyRef.current = false; setBusy(false); }
  }

  return (
    <section className="self-edit-panel" data-testid="managed-tasks" aria-labelledby={`${ids}-title`} aria-busy={busy || undefined} ref={root}>
      <h2 className="form-section" id={`${ids}-title`} data-testid="managed-tasks-title" tabIndex={-1}>{tr("side.tasks")}</h2>
      <p className="hint">{tr("managed.work.tasks.lead", { name })}</p>
      {viewOnly ? <p className="notice" role="status" data-testid="managed-tasks-readonly" tabIndex={-1}>{tr("managed.work.tasks.readOnly", { name })}</p> : null}
      {error ? <p className="error" role="alert" id={errorId} data-testid="managed-tasks-error">{error}</p> : null}
      <p className="sr-only" role="status" data-testid="managed-tasks-status">{did}</p>
      {tasks === null ? <p className="hint" role="status" data-testid="managed-tasks-loading">{tr("common.loading")}</p>
        : tasks === undefined ? <p className="error" role="alert" data-testid="managed-tasks-load-error">{tr("tasks.err.load")}</p>
        : tasks.length === 0 ? <p className="admin-note" data-testid="managed-tasks-empty">{tr("tasks.empty")}</p>
        : (
          <ul className="plans-list">
            {tasks.map((task) => (
              <li key={task.id} data-id={task.id} className={`plans-row task-row${task.state === "done" || task.cancelled ? " ended" : ""}`} data-testid="task-row" data-state={task.state}>
                <span className="plans-text">
                  <b id={titleId(task.id)}>{task.title}</b>
                  <small>{taskLabel(task)}{task.attempts > 0 ? ` · ${tr("tasks.attempt", { count: task.attempts, max: TASK_LIMITS.maxAttempts })}` : ""} · {task.state === "queued" ? tr("tasks.due", { at: at(task.dueAt), when: when(task.dueAt) }) : tr("tasks.updated", { at: at(task.updatedAt) })}</small>
                  {task.text ? <small className="task-text">{task.text}</small> : null}
                  {task.result ? <small className="task-result">{tr("tasks.result", { text: task.result })}</small> : null}
                </span>
                {!viewOnly && taskActions(task).includes("cancel") ? (
                  <span className="plans-actions">
                    <button type="button" className="danger" data-testid="task-cancel" aria-disabled={busy}
                      aria-describedby={error && refused === task.id ? `${titleId(task.id)} ${errorId}` : titleId(task.id)} onClick={() => void cancel(task.id)}>{tr("common.cancel")}</button>
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        )}
    </section>
  );
}

function ManagedPlans({ api, agentId, onSignedOut }: { api: Api; agentId: string; onSignedOut: () => void }) {
  const tr = useT();
  const ids = useId();
  const [plans, setPlans] = useState<{ promises: PromiseView[]; reminders: ReminderView[] } | null | undefined>(null);
  useEffect(() => {
    let live = true;
    Promise.resolve().then(() => Promise.all([api.promises({ agentId }), api.reminders({ agentId })])).then(([promises, reminders]) => { if (live) setPlans({ promises, reminders }); }, (e) => {
      if (!live) return;
      if (e instanceof SignedOutError) onSignedOut(); else setPlans(undefined);
    });
    return () => { live = false; };
  }, [api, agentId, onSignedOut]);
  return (
    <section className="self-edit-panel" data-testid="managed-plans" aria-labelledby={`${ids}-title`}>
      <h2 className="form-section" id={`${ids}-title`}>{tr("agent.menu.reminders")}</h2>
      {plans === null ? <p className="hint" role="status" data-testid="managed-plans-loading">{tr("common.loading")}</p>
        : plans === undefined ? <p className="error" role="alert" data-testid="managed-plans-error">{tr("reminders.err.load")}</p>
        : (
          <>
            <h3>{tr("reminders.promises")}</h3>
            {plans.promises.length === 0 ? <p className="admin-note" data-testid="managed-promises-empty">{tr("reminders.promises.noneOpen")}</p> : (
              <ul className="plans-list">
                {plans.promises.map((p) => (
                  <li key={p.id} className={`plans-row${p.overdue ? " overdue" : ""}`} data-testid="promise-row" data-overdue={p.overdue ? "true" : "false"}>
                    <span className="plans-text">
                      <b>{p.text}</b>
                      <small>{p.dueAt ? tr(p.overdue ? "reminders.wasDue" : "reminders.due", { at: at(p.dueAt), when: when(p.dueAt) }) : tr("reminders.noDue")}</small>
                    </span>
                    {p.overdue ? <span className="tag overdue-tag">{tr("reminders.overdue")}</span> : null}
                  </li>
                ))}
              </ul>
            )}
            <h3>{tr("side.reminders")}</h3>
            {plans.reminders.length === 0 ? <p className="admin-note" data-testid="managed-reminders-empty">{tr("reminders.noneWaiting")}</p> : (
              <ul className="plans-list">
                {plans.reminders.map((r) => (
                  <li key={r.id} className="plans-row" data-testid="reminder-row" data-id={r.id}>
                    <span className="plans-text"><b>{r.note}</b><small>{at(r.dueAt)} ({when(r.dueAt)})</small></span>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
    </section>
  );
}

function ManagedActivity({ api, agentId, onSignedOut }: { api: Api; agentId: string; onSignedOut: () => void }) {
  const tr = useT();
  const ids = useId();
  const [entries, setEntries] = useState<ActivityEntry[] | null | undefined>(null);
  useEffect(() => {
    let live = true;
    Promise.resolve().then(() => api.activity({ agentId, limit: ACTIVITY_LIMIT })).then((v) => { if (live) setEntries(v); }, (e) => {
      if (!live) return;
      if (e instanceof SignedOutError) onSignedOut(); else setEntries(undefined);
    });
    return () => { live = false; };
  }, [api, agentId, onSignedOut]);
  return (
    <section className="self-edit-panel" data-testid="managed-activity" aria-labelledby={`${ids}-title`}>
      <h2 className="form-section" id={`${ids}-title`}>{tr("managed.work.activity.title")}</h2>
      {entries === null ? <p className="hint" role="status" data-testid="managed-activity-loading">{tr("common.loading")}</p>
        : entries === undefined ? <p className="error" role="alert" data-testid="managed-activity-error">{tr("activity.loadError")}</p>
        : entries.length === 0 ? <p className="admin-note" data-testid="managed-activity-empty">{tr("activity.empty")}</p>
        : (
          <ol className="audit-list" aria-label={tr("activity.listLabel")}>
            {entries.map((e) => {
              const failed = e.endedAt !== undefined && e.ok !== true;
              const took = duration(e.startedAt, e.endedAt);
              return (
                <li key={e.id} className={failed ? "audit-row warn" : "audit-row"} data-testid="activity-row" data-tool={e.tool}>
                  <time dateTime={e.startedAt} title={formatDate(e.startedAt, FULL)}>{ago(e.startedAt)}</time>
                  <span className="audit-what"><b>{e.tool}</b></span>
                  <span className="activity-state">{activityOutcome(e)}{took ? ` · ${took}` : ""}</span>
                </li>
              );
            })}
          </ol>
        )}
    </section>
  );
}

function ManagedUsage({ api, agentId, name, onSignedOut }: { api: Api; agentId: string; name: string; onSignedOut: () => void }) {
  const tr = useT();
  const ids = useId();
  const [range, setRange] = useState<UsageRange>("today");
  const [line, setLine] = useState<UsageLine | null | undefined | "none">(null); // null loading; undefined failed; "none" no turns
  useEffect(() => {
    let live = true;
    setLine(null);
    Promise.resolve().then(() => api.usage(range)).then((r) => { if (live) setLine(r.agents.find((a) => a.key === agentId) ?? "none"); }, (e) => {
      if (!live) return;
      if (e instanceof SignedOutError) onSignedOut(); else setLine(undefined);
    });
    return () => { live = false; };
  }, [api, agentId, range, onSignedOut]);
  return (
    <section className="self-edit-panel" data-testid="managed-usage" aria-labelledby={`${ids}-title`} aria-busy={line === null || undefined}>
      <h2 className="form-section" id={`${ids}-title`}>{USAGE_TEXT.title}</h2>
      <label className="plans-pick">{tr("managed.work.usage.range")}{" "}
        <select data-testid="managed-usage-range" value={range} onChange={(e) => setRange(e.target.value as UsageRange)}>
          {USAGE_RANGES.map((r) => <option key={r} value={r}>{USAGE_TEXT.ranges[r]}</option>)}
        </select>
      </label>
      <div role="status">
        {line === null ? <p className="hint" data-testid="managed-usage-loading">{tr("settings.usage.loading")}</p>
          : line === undefined ? <p className="error" data-testid="managed-usage-error">{USAGE_TEXT.failed}</p>
          : line === "none" ? <p className="admin-note" data-testid="managed-usage-empty">{tr("managed.work.usage.none", { name })}</p>
          : (
            <dl className="usage-bucket-list" data-testid="managed-usage-line">
              <div><dt>{USAGE_TEXT.turns}</dt><dd data-testid="managed-usage-turns">{line.turns}</dd></div>
              <div><dt>{USAGE_TEXT.priced}</dt><dd data-testid="managed-usage-tokens">{totalTokensText(line.pricedTokens, line.estTurns)}</dd></div>
              <div><dt>{USAGE_TEXT.cost}</dt><dd data-testid="managed-usage-cost">{costText(line)}</dd></div>
            </dl>
          )}
      </div>
    </section>
  );
}
