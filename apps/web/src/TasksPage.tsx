// The task queue (spec 06.3), owner only: what each agent has queued, running or finished. The owner can add a task, approve a
// held one (made while the agent handled member or web input), cancel, or retry. Task text is data: shown as text, never run here.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ApiError, SignedOutError, type Api } from "./api";
import { TASK_LIMITS, type TaskState, type TaskView } from "./contract";
import { when, type PlanAgent } from "./RemindersPage";
import { orgOptions } from "./OrgTreeList";
import { forbiddenText } from "./notEncrypted";
import { t, useT, type TKey } from "./i18n";
import { formatDate } from "./i18n/dates";
import { useReturnFocus } from "./modalFocus";
import { useFocusAfter, type FocusTo } from "./focusAfter";
import { useFocusOnOpen } from "./focusOnOpen";

const at = (iso: string) => formatDate(iso, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

function errorText(e: unknown): string {
  if (e instanceof ApiError && e.status === 404) return t("tasks.err.gone");
  if (e instanceof ApiError && e.status === 400) return t("tasks.err.refused");
  if (e instanceof ApiError && (e.status === 403 || e.status === 401)) return forbiddenText(e);
  return t("tasks.err.generic");
}

/** The word shown for a task: cancelled and held beat the stored state, because they decide what the owner can do. */
const STATE_KEY: Readonly<Record<TaskState, TKey>> = {
  queued: "tasks.state.queued", running: "tasks.state.running", done: "tasks.state.done", failed: "tasks.state.failed", blocked: "tasks.state.blocked",
};
type TaskAction = "approve" | "cancel" | "retry";
/** The row buttons a task shows, in screen order (the same rules as the row below). */
export function taskActions(task: TaskView): TaskAction[] {
  const out: TaskAction[] = [];
  if (task.held && !task.cancelled) out.push("approve");
  if (!task.cancelled && (task.state === "queued" || task.state === "running" || task.state === "blocked")) out.push("cancel");
  if (task.cancelled || task.state === "failed" || task.state === "blocked") out.push("retry");
  return out;
}

export function taskLabel(task: TaskView): string {
  if (task.cancelled) return t("tasks.state.cancelled");
  if (task.held) return t("tasks.state.held");
  return t(STATE_KEY[task.state]);
}

export function TasksPage({ api, agents, onSignedOut, onBack }: {
  api: Api; agents: readonly PlanAgent[]; onSignedOut: () => void; onBack?: (() => void) | undefined;
}) {
  const tr = useT();
  // Tasks a11y [automapal-orcie-fe-3]: the title takes focus when the page opens (#463), as on Reminders.
  const titleRef = useFocusOnOpen();
  const [agentId, setAgentId] = useState<string | undefined>(undefined);
  const [state, setState] = useState<TaskState | "">("");
  const [tasks, setTasks] = useState<TaskView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  // Tasks/Reminders a11y [automapal-orcie-fe]: busy buttons are aria-disabled, not disabled (a disabled button drops focus to the
  // page, #858; a refused Add left it there), so this ref stops a second press while one runs.
  const busyRef = useRef(false);
  const [newAgent, setNewAgent] = useState("");
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  /** The add form is closed behind an "Add a task" button, as on the Passwords page. */
  const [adding, setAdding] = useState(false);
  const addOpen = useRef<HTMLButtonElement>(null);
  useReturnFocus({ active: adding, fallback: () => addOpen.current });
  const name = (id: string) => agents.find((a) => a.id === id)?.name ?? id;
  // #250 [automapal-orcie-frontend]: each row's Approve, Cancel and Retry read the same in every row, so they are described by
  // the row's title; Add is described by the refusal while there is one; and an always-mounted status line says what an add
  // or action did, since focus moves on (to "Add a task", the next button or the heading) and the change is otherwise silent.
  const ids = useId();
  const titleId = (id: string) => `${ids}-title-${id}`;
  const errorId = `${ids}-error`;
  const [did, setDid] = useState("");
  // Lead #385 [automapal-orcie-fe-3]: after a refused Approve, Cancel or Retry, focus is back on that button and the refusal
  // describes it too (as on Reminders), so the reason is linked to the control and still said when the owner comes back to it.
  const [refused, setRefused] = useState<{ id: string; a: TaskAction } | undefined>(undefined);
  const rowDesc = (id: string, a: TaskAction) => (error && refused?.id === id && refused.a === a ? `${titleId(id)} ${errorId}` : titleId(id));

  const load = useCallback(async (): Promise<TaskView[] | undefined> => {
    setLoading(true); setError(undefined); setRefused(undefined);
    try { const list = await api.tasks({ ...(agentId ? { agentId } : {}), ...(state ? { state } : {}) }); setTasks(list); return list; }
    catch (e) { if (e instanceof SignedOutError) { onSignedOut(); return undefined; } setError(t("tasks.err.load")); return undefined; }
    finally { setLoading(false); }
  }, [api, agentId, state, onSignedOut]);
  useEffect(() => { void load(); }, [load]);

  // #269 [automapal-orcie-fe-3]: Approve, Cancel and Retry hide themselves (or the row goes), so focus fell to the page. After
  // the action: the same button if the row still shows it, else the row's first one, else the page heading; on a refusal the
  // pressed button again.
  const focusAfter = useFocusAfter();
  const button = (id: string, a: TaskAction): FocusTo => ({ testid: `task-${a}`, row: id, rowTestid: "task-row", rowAttr: "id" });
  async function act(id: string, a: TaskAction) {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setError(undefined); setDid(""); setRefused(undefined);
    const taskTitle = tasks.find((x) => x.id === id)?.title ?? "";
    try {
      await api.taskAction(id, a);
      setDid(t(`tasks.did.${a}`, { title: taskTitle }));
      const after = (await load())?.find((x) => x.id === id);
      const shown = after ? taskActions(after) : [];
      const next = shown.includes(a) ? a : shown[0];
      focusAfter(next ? button(id, next) : { testid: "tasks-heading" });
    } catch (e) {
      if (e instanceof SignedOutError) { onSignedOut(); return; }
      setError(errorText(e)); setRefused({ id, a });
      focusAfter(button(id, a));
    } finally { busyRef.current = false; setBusy(false); }
  }
  // Added: the form closes and focus returns to "Add a task" (useReturnFocus). Refused: the form stays, the reason is announced,
  // and focus stays where it was (Add, or the field Enter was pressed in).
  async function add() {
    if (busyRef.current || newAgent === "" || title.trim() === "") return;
    busyRef.current = true; setBusy(true); setError(undefined); setDid(""); setRefused(undefined);
    try { await api.addTask({ agentId: newAgent, title, text }); setDid(t("tasks.added", { title: title.trim() })); setTitle(""); setText(""); setAdding(false); await load(); }
    catch (e) { if (e instanceof SignedOutError) { onSignedOut(); return; } setError(errorText(e)); }
    finally { busyRef.current = false; setBusy(false); }
  }
  function closeAdd() { if (busyRef.current) return; setAdding(false); setNewAgent(""); setTitle(""); setText(""); }

  return (
    <section className="admin plans-page tasks-page" data-testid="tasks-page" aria-label={tr("side.tasks")}>
      <h1 className="org-title" ref={titleRef} data-testid="tasks-heading" tabIndex={-1}>
        {onBack ? <button type="button" className="back" data-testid="back" onClick={onBack} aria-label={tr("gs.back")}>‹</button> : null}
        {tr("side.tasks")}
      </h1>
      <p className="admin-sub page-lead">{tr("tasks.lead")}</p>
      <div className="plans-filters">
        <label>{tr("tasks.agent")}
          <select data-testid="tasks-agent" value={agentId ?? ""} onChange={(e) => setAgentId(e.target.value || undefined)}>
            <option value="">{tr("tasks.allAgents")}</option>
            {orgOptions(agents).map((o) => <option key={o.agent.id} value={o.agent.id}>{o.label}</option>)}
          </select>
        </label>
        <label>{tr("tasks.show")}
          <select data-testid="tasks-state" value={state} onChange={(e) => setState(e.target.value as TaskState | "")}>
            <option value="">{tr("tasks.all")}</option>
            {(Object.keys(STATE_KEY) as TaskState[]).map((s) => <option key={s} value={s}>{tr(STATE_KEY[s])}</option>)}
          </select>
        </label>
      </div>
      {error ? <p className="error" role="alert" id={errorId} data-testid="tasks-error">{error}</p> : null}
      <p className="sr-only" role="status" data-testid="tasks-status">{did}</p>

      {adding ? (
        <form className="provider-signin vault-form tasks-add" data-testid="task-add-form" onSubmit={(e) => { e.preventDefault(); void add(); }}
          onKeyDown={(e) => { if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); closeAdd(); } }}>
          <h2>{tr("tasks.add.open")}</h2>
          <label className="vault-field">{tr("tasks.agent")}
            <select data-testid="task-add-agent" value={newAgent} onChange={(e) => setNewAgent(e.target.value)} aria-required="true" autoFocus>
              <option value="">{tr("tasks.add.choose")}</option>
              {orgOptions(agents).map((o) => <option key={o.agent.id} value={o.agent.id}>{o.label}</option>)}
            </select>
          </label>
          <label className="vault-field">{tr("tasks.add.title")}
            <input data-testid="task-add-title" value={title} maxLength={TASK_LIMITS.title} aria-required="true" onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label className="vault-field"><span>{tr("tasks.add.text")} <span className="field-hint">{tr("tasks.add.optional")}</span></span>
            <textarea data-testid="task-add-text" rows={4} value={text} maxLength={TASK_LIMITS.text} onChange={(e) => setText(e.target.value)} />
          </label>
          <div className="row">
            <button type="submit" className="primary" data-testid="task-add" aria-disabled={busy} aria-describedby={error ? errorId : undefined} disabled={newAgent === "" || title.trim() === ""}>{busy ? tr("header.add.busy") : tr("tasks.add.submit")}</button>
            <button type="button" data-testid="task-add-cancel" aria-disabled={busy} onClick={closeAdd}>{tr("common.cancel")}</button>
          </div>
        </form>
      ) : (
        <div className="row tasks-add-row">
          <button type="button" className="gs-action primary" data-testid="task-add-open" ref={addOpen} onClick={() => setAdding(true)}>{tr("tasks.add.open")}</button>
        </div>
      )}

      {!loading && tasks.length === 0 ? <p className="admin-note" data-testid="tasks-empty">{tr("tasks.empty")}</p> : null}
      <ul className="plans-list">
        {tasks.map((t) => (
          <li key={t.id} data-id={t.id} className={`plans-row task-row${t.state === "done" || t.cancelled ? " ended" : ""}`} data-testid="task-row" data-state={t.state} data-held={t.held ? "true" : "false"} data-cancelled={t.cancelled ? "true" : "false"}>
            <span className="plans-text">
              <b id={titleId(t.id)}>{t.title}</b>
              <small>{name(t.agentId)} · {taskLabel(t)}{t.attempts > 0 ? ` · ${tr("tasks.attempt", { count: t.attempts, max: TASK_LIMITS.maxAttempts })}` : ""} · {t.state === "queued" ? tr("tasks.due", { at: at(t.dueAt), when: when(t.dueAt) }) : tr("tasks.updated", { at: at(t.updatedAt) })}</small>
              {t.text ? <small className="task-text">{t.text}</small> : null}
              {t.result ? <small className="task-result" data-testid="task-result">{tr("tasks.result", { text: t.result })}</small> : null}
            </span>
            <span className="plans-actions">
              {t.held && !t.cancelled ? <button type="button" data-testid="task-approve" aria-disabled={busy} aria-describedby={rowDesc(t.id, "approve")} onClick={() => void act(t.id, "approve")}>{tr("tasks.approve")}</button> : null}
              {!t.cancelled && (t.state === "queued" || t.state === "running" || t.state === "blocked") ? <button type="button" className="danger" data-testid="task-cancel" aria-disabled={busy} aria-describedby={rowDesc(t.id, "cancel")} onClick={() => void act(t.id, "cancel")}>{tr("common.cancel")}</button> : null}
              {t.cancelled || t.state === "failed" || t.state === "blocked" ? <button type="button" data-testid="task-retry" aria-disabled={busy} aria-describedby={rowDesc(t.id, "retry")} onClick={() => void act(t.id, "retry")}>{tr("common.retry")}</button> : null}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
