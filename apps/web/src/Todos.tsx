// #1669 slice 4 [automapal-orcie-fe-2] (d1669 §7): the To-dos section of the personal queue (Needs you). One card per open to-do
// an agent handed the reader in a room: the room, the agent, on whose behalf, the title, body, suggested action, https links and
// due day, with Done, Rework and Reject and an optional note. All of it is the agent's text, so it is shown as plain text, and a
// tainted card is labelled. A to-do never grants access, and each card says so. There is no `todos.changed` stream event yet, so
// the list is read on load, when `changes` bumps, after each action and once a minute.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ApiError, SignedOutError, type Api } from "./api";
import { Avatar } from "./Avatar";
import { TODO_LIMITS, type TodoAction, type TodoCard } from "./todosStub";
import { useT, type TKey } from "./i18n";
import { formatDate } from "./i18n/dates";
import { needsErrorText } from "./NeedsPage";

/** A to-do's due day ("2026-12-30") in Orcie's language. The day is a calendar day, so it is read and said in UTC. */
export function todoDueDay(iso: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return formatDate(d, { dateStyle: "medium", timeZone: "UTC" });
}

export function todoErrorText(e: unknown, tr: (k: TKey) => string): string {
  if (e instanceof ApiError) {
    if (e.status === 409) return tr("todos.err.closed");
    if (e.status === 403 && e.code === "recipient_not_eligible") return tr("todos.err.noAccess");
  }
  return needsErrorText(e);
}

const ACTIONS: readonly { action: TodoAction; testid: string; key: TKey; done: TKey }[] = [
  { action: "complete", testid: "todo-done", key: "todos.complete", done: "todos.done.complete" },
  { action: "rework", testid: "todo-rework", key: "todos.rework", done: "todos.done.rework" },
  { action: "reject", testid: "todo-reject", key: "todos.reject", done: "todos.done.reject" },
];
export const TODOS_POLL_MS = 60_000;

export function Todos({ api, changes = 0, onCount, onOpenConversation, onSignedOut, pollMs = TODOS_POLL_MS }: {
  api: Api; changes?: number;
  onCount: (open: number) => void;
  onOpenConversation: (conversationId: string) => void;
  onSignedOut: () => void;
  pollMs?: number;
}) {
  const tr = useT();
  const [list, setList] = useState<TodoCard[]>([]);
  const [said, setSaid] = useState("");
  const seq = useRef(0);
  const load = useCallback(async () => {
    // A server (or a test fake) without to-dos has no `todos`, or answers 404/501: no section and a count of 0, never an error.
    if (typeof (api as Partial<Api>).todos !== "function") { onCount(0); return; }
    const mine = ++seq.current;
    let rows: TodoCard[];
    try { rows = (await api.todos()) ?? []; } catch (e) { if (e instanceof SignedOutError) { onSignedOut(); return; } return; }
    if (mine !== seq.current) return;
    setList(rows); onCount(rows.length);
  }, [api, onCount, onSignedOut]);
  useEffect(() => { void load(); }, [load, changes]);
  useEffect(() => {
    if (!(pollMs > 0)) return undefined;
    const h = setInterval(() => { void load(); }, pollMs);
    return () => clearInterval(h);
  }, [load, pollMs]);

  async function act(td: TodoCard, action: TodoAction, note: string, done: TKey): Promise<string | undefined> {
    setSaid("");
    try { await api.actOnTodo(td.id, action, note); }
    catch (e) {
      if (e instanceof SignedOutError) { onSignedOut(); return undefined; }
      return todoErrorText(e, tr);
    }
    seq.current++; // a read already on its way may still list the card
    const rest = list.filter((x) => x.id !== td.id);
    setList(rest); onCount(rest.length);
    setSaid(tr(done, { title: td.title }));
    void load();
    return undefined;
  }

  return (
    <>
      <p className="sr-only" role="status" data-testid="todos-status">{said}</p>
      {list.length > 0 ? (
        <section className="todos" data-testid="todos-section" aria-labelledby="todos-h">
          <h2 className="plans-h" id="todos-h">{tr("todos.title")} <span className="todos-count" data-testid="todos-count">{list.length}</span></h2>
          <ol className="needs-list">
            {list.map((td) => <TodoItem key={td.id} td={td} act={act} onOpenConversation={onOpenConversation} />)}
          </ol>
        </section>
      ) : null}
    </>
  );
}

function TodoItem({ td, act, onOpenConversation }: {
  td: TodoCard;
  act: (td: TodoCard, action: TodoAction, note: string, done: TKey) => Promise<string | undefined>;
  onOpenConversation: (conversationId: string) => void;
}) {
  const tr = useT();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  // As on a request card (#334): busy buttons are aria-disabled, so the one pressed keeps focus; the ref turns back a second
  // press in the same tick.
  const going = useRef(false);
  const id = useId();
  const about = `${id}-who ${id}-title${error ? ` ${id}-error` : ""} ${id}-access`;
  async function run(action: TodoAction, done: TKey) {
    if (busy || going.current) return;
    going.current = true; setBusy(true); setError(undefined);
    let err: string | undefined;
    try { err = await act(td, action, note, done); } finally { going.current = false; }
    setBusy(false); if (err) setError(err);
  }
  const s = td.source;
  return (
    <li className={`req-card todo-card${td.tainted ? " tainted" : ""}`} data-testid="todo-card" data-id={td.id}>
      <div className="req-head">
        <Avatar name={s.agentName} size="sm" />
        <b id={`${id}-who`} data-testid="todo-agent">{s.agentName}</b>
        <span className="req-meta">
          {tr("todos.inRoom")}{" "}
          <button type="button" className="gs-link" data-testid="todo-room" aria-describedby={about} onClick={() => onOpenConversation(s.conversationId)}>{s.roomTitle}</button>
          {s.onBehalfOf ? <span data-testid="todo-behalf"> · {tr("todos.onBehalf", { name: s.onBehalfOf.name })}</span> : null}
          {td.due ? <span data-testid="todo-due"> · {tr("todos.due", { day: todoDueDay(td.due) })}</span> : null}
        </span>
      </div>
      <p className="req-title" id={`${id}-title`} data-testid="todo-title">{td.title}</p>
      {td.body ? <p className="req-body" data-testid="todo-body">{td.body}</p> : null}
      {td.action ? <p className="req-action" data-testid="todo-action"><span>{tr("todos.action")}</span> {td.action}</p> : null}
      {td.links?.length ? (
        <ul className="todo-links">
          {td.links.map((l, i) => <li key={i}><a data-testid="todo-link" href={l.url} target="_blank" rel="noopener noreferrer">{l.label || l.url}</a></li>)}
        </ul>
      ) : null}
      {td.tainted ? <p className="req-taint" data-testid="todo-tainted">{tr("needs.tainted")}</p> : null}
      <p className="admin-note todo-no-access" id={`${id}-access`} data-testid="todo-no-access">{tr("todos.noAccess")}</p>
      <label className="todo-note-label" htmlFor={`${id}-note`}>{tr("todos.note")}</label>
      <textarea id={`${id}-note`} className="todo-note" data-testid="todo-note" rows={2} maxLength={TODO_LIMITS.noteMax} value={note} onChange={(e) => setNote(e.target.value)} />
      <div className="req-options">
        {ACTIONS.map((a) => (
          <button key={a.action} type="button" className={a.action === "complete" ? "primary" : undefined} data-testid={a.testid}
            aria-disabled={busy} aria-describedby={about} onClick={() => void run(a.action, a.done)}>{tr(a.key)}</button>
        ))}
      </div>
      {error ? <p className="error" role="alert" id={`${id}-error`} data-testid="todo-error">{error}</p> : null}
    </li>
  );
}
