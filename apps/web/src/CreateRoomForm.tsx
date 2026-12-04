import { useState, type FormEvent } from "react";
import { Avatar } from "./Avatar";
import { uiStatus } from "./status";
import { ROOM_TITLE_MAX, type AgentView, type CreateRoomBody } from "./contract";
import { createErrorText } from "./formError";

// Create a room (U2), adapted under D38 from the earlier Orcie room dialog: name, the agents to add (none ticked), and how
// replies work.
export function CreateRoomForm({ agents, onCreate, onCancel }: { agents: readonly AgentView[]; onCreate: (body: CreateRoomBody) => Promise<void>; onCancel: () => void }) {
  const [title, setTitle] = useState("");
  const [chosen, setChosen] = useState<readonly string[]>([]);
  const [mode, setMode] = useState<"parallel" | "sequential">("parallel");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const valid = title.length >= 1 && title.length <= ROOM_TITLE_MAX && title.trim().length > 0;

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError(undefined);
    try { await onCreate({ title, agentIds: chosen, ...(mode === "sequential" ? { replyMode: mode } : {}) }); }
    catch (err) { setError(createErrorText(err, "room")); }
    finally { setBusy(false); }
  }
  const toggle = (id: string) => setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]));
  return (
    <form className="create-form" onSubmit={(e) => void submit(e)} aria-label="Create a room">
      <h1>Create a room</h1>
      <p className="hint">Every agent you add sees everything said here.</p>
      <label>Name
        <input data-testid="room-title" value={title} maxLength={ROOM_TITLE_MAX + 20} onChange={(e) => setTitle(e.target.value)} autoComplete="off" placeholder="e.g. design" />
      </label>
      <fieldset className="pick-agents">
        <legend>Agents</legend>
        {agents.length === 0 ? <p className="hint">No agents yet. Hire one first, or add them later.</p> : null}
        {agents.map((a) => (
          <label key={a.id} className="check pick-agent">
            <input type="checkbox" aria-label={a.name} checked={chosen.includes(a.id)} onChange={() => toggle(a.id)} />
            <Avatar name={a.name} size="sm" status={uiStatus(a.status)} />
            <span>{a.name}</span>
          </label>
        ))}
      </fieldset>
      <label>Replies
        <select data-testid="room-reply-mode" value={mode} onChange={(e) => setMode(e.target.value === "sequential" ? "sequential" : "parallel")}>
          <option value="parallel">All agents reply at once (faster)</option>
          <option value="sequential">One at a time, each sees the earlier replies</option>
        </select>
      </label>
      {error ? <p data-testid="form-error" role="alert" className="error">{error}</p> : null}
      <div className="actions">
        <button type="button" data-testid="room-create" disabled={!valid || busy} onClick={() => void submit()}>Create room</button>
        <button type="button" data-testid="form-cancel" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
