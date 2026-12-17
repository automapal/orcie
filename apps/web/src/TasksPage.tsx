// The task queue (spec 06.3), owner only: what each agent has queued, running or finished. The owner can add a task, approve a
// held one (made while the agent handled member or web input), cancel, or retry. Task text is data: shown as text, never run here.
import { useCallback, useEffect, useState } from "react";
import { ApiError, SignedOutError, type Api } from "./api";
import { TASK_LIMITS, type TaskState, type TaskView } from "./contract";
import { when, type PlanAgent } from "./RemindersPage";
import { orgOptions } from "./OrgTreeList";
import { forbiddenText } from "./notEncrypted";

const at = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });

function errorText(e: unknown): string {
  if (e instanceof ApiError && e.status === 404) return "That task is gone, or tasks are not available to you.";
  if (e instanceof ApiError && e.status === 400) return "That task was refused. Check the title and text.";
  if (e instanceof ApiError && (e.status === 403 || e.status === 401)) return forbiddenText(e);
  return "That did not work. Try again.";
}

/** The word shown for a task: cancelled and held beat the stored state, because they decide what the owner can do. */
export function taskLabel(t: TaskView): string {
  if (t.cancelled) return "Cancelled";
  if (t.held) return "Waiting for your approval";
  return ({ queued: "Queued", running: "Running", done: "Done", failed: "Failed", blocked: "Blocked" } as const)[t.state];
}

export function TasksPage({ api, agents, onSignedOut, onBack }: {
  api: Api; agents: readonly PlanAgent[]; onSignedOut: () => void; onBack?: (() => void) | undefined;
}) {
  const [agentId, setAgentId] = useState<string | undefined>(undefined);
  const [state, setState] = useState<TaskState | "">("");
  const [tasks, setTasks] = useState<TaskView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [newAgent, setNewAgent] = useState("");
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  /** The add form is closed behind an "Add a task" button, as on the Passwords page. */
  const [adding, setAdding] = useState(false);
  const name = (id: string) => agents.find((a) => a.id === id)?.name ?? id;

  const load = useCallback(async () => {
    setLoading(true); setError(undefined);
    try { setTasks(await api.tasks({ ...(agentId ? { agentId } : {}), ...(state ? { state } : {}) })); }
    catch (e) { if (e instanceof SignedOutError) { onSignedOut(); return; } setError("Could not load tasks. Try again."); }
    finally { setLoading(false); }
  }, [api, agentId, state, onSignedOut]);
  useEffect(() => { void load(); }, [load]);

  async function run(f: () => Promise<unknown>) {
    setBusy(true); setError(undefined);
    try { await f(); await load(); }
    catch (e) { if (e instanceof SignedOutError) { onSignedOut(); return; } setError(errorText(e)); }
    finally { setBusy(false); }
  }
  async function add() {
    if (newAgent === "" || title.trim() === "") return;
    await run(async () => { await api.addTask({ agentId: newAgent, title, text }); setTitle(""); setText(""); setAdding(false); });
  }
  function closeAdd() { setAdding(false); setNewAgent(""); setTitle(""); setText(""); }

  return (
    <section className="admin plans-page tasks-page" data-testid="tasks-page" aria-label="Tasks">
      <h1 className="org-title">
        {onBack ? <button type="button" className="back" data-testid="back" onClick={onBack} aria-label="Back to conversations">‹</button> : null}
        Tasks
      </h1>
      <p className="admin-sub page-lead">Work queued for your agents. A task an agent made after reading a web page or a member's message waits here until you approve it.</p>
      <div className="plans-filters">
        <label>Agent
          <select data-testid="tasks-agent" value={agentId ?? ""} onChange={(e) => setAgentId(e.target.value || undefined)}>
            <option value="">All agents</option>
            {orgOptions(agents).map((o) => <option key={o.agent.id} value={o.agent.id}>{o.label}</option>)}
          </select>
        </label>
        <label>Show
          <select data-testid="tasks-state" value={state} onChange={(e) => setState(e.target.value as TaskState | "")}>
            <option value="">All</option>
            <option value="queued">Queued</option><option value="running">Running</option><option value="done">Done</option>
            <option value="failed">Failed</option><option value="blocked">Blocked</option>
          </select>
        </label>
      </div>
      {error ? <p className="error" role="alert" data-testid="tasks-error">{error}</p> : null}

      {adding ? (
        <form className="provider-signin vault-form tasks-add" data-testid="task-add-form" onSubmit={(e) => { e.preventDefault(); void add(); }}
          onKeyDown={(e) => { if (e.key === "Escape") closeAdd(); }}>
          <h2>Add a task</h2>
          <label className="vault-field">Agent
            <select data-testid="task-add-agent" value={newAgent} onChange={(e) => setNewAgent(e.target.value)} autoFocus>
              <option value="">Choose an agent</option>
              {orgOptions(agents).map((o) => <option key={o.agent.id} value={o.agent.id}>{o.label}</option>)}
            </select>
          </label>
          <label className="vault-field">Title
            <input data-testid="task-add-title" value={title} maxLength={TASK_LIMITS.title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label className="vault-field"><span>What to do <span className="field-hint">(optional)</span></span>
            <textarea data-testid="task-add-text" rows={4} value={text} maxLength={TASK_LIMITS.text} onChange={(e) => setText(e.target.value)} />
          </label>
          <div className="row">
            <button type="submit" className="primary" data-testid="task-add" disabled={busy || newAgent === "" || title.trim() === ""}>{busy ? "Adding…" : "Add task"}</button>
            <button type="button" data-testid="task-add-cancel" disabled={busy} onClick={closeAdd}>Cancel</button>
          </div>
        </form>
      ) : (
        <div className="row tasks-add-row">
          <button type="button" className="gs-action primary" data-testid="task-add-open" onClick={() => setAdding(true)}>Add a task</button>
        </div>
      )}

      {!loading && tasks.length === 0 ? <p className="admin-note" data-testid="tasks-empty">No tasks yet.</p> : null}
      <ul className="plans-list">
        {tasks.map((t) => (
          <li key={t.id} className={`plans-row task-row${t.state === "done" || t.cancelled ? " ended" : ""}`} data-testid="task-row" data-state={t.state} data-held={t.held ? "true" : "false"} data-cancelled={t.cancelled ? "true" : "false"}>
            <span className="plans-text">
              <b>{t.title}</b>
              <small>{name(t.agentId)} · {taskLabel(t)}{t.attempts > 0 ? ` · attempt ${t.attempts} of ${TASK_LIMITS.maxAttempts}` : ""} · {t.state === "queued" ? `due ${at(t.dueAt)} (${when(t.dueAt)})` : `updated ${at(t.updatedAt)}`}</small>
              {t.text ? <small className="task-text">{t.text}</small> : null}
              {t.result ? <small className="task-result" data-testid="task-result">Result: {t.result}</small> : null}
            </span>
            <span className="plans-actions">
              {t.held && !t.cancelled ? <button type="button" data-testid="task-approve" disabled={busy} onClick={() => void run(() => api.taskAction(t.id, "approve"))}>Approve</button> : null}
              {!t.cancelled && (t.state === "queued" || t.state === "running" || t.state === "blocked") ? <button type="button" className="danger" data-testid="task-cancel" disabled={busy} onClick={() => void run(() => api.taskAction(t.id, "cancel"))}>Cancel</button> : null}
              {t.cancelled || t.state === "failed" || t.state === "blocked" ? <button type="button" data-testid="task-retry" disabled={busy} onClick={() => void run(() => api.taskAction(t.id, "retry"))}>Retry</button> : null}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
