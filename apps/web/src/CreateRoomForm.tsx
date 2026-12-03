import { useState, type FormEvent } from "react";
import { ROOM_TITLE_MAX, type AgentView, type CreateRoomBody } from "./contract";
import { createErrorText } from "./formError";

export function CreateRoomForm({ agents, onCreate, onCancel }: { agents: readonly AgentView[]; onCreate: (body: CreateRoomBody) => Promise<void>; onCancel: () => void }) {
  const [title, setTitle] = useState("");
  const [chosen, setChosen] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const valid = title.length >= 1 && title.length <= ROOM_TITLE_MAX && title.trim().length > 0;

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError(undefined);
    try { await onCreate({ title, agentIds: chosen }); }
    catch (err) { setError(createErrorText(err, "room")); }
    finally { setBusy(false); }
  }
  const toggle = (id: string) => setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]));
  return (
    <form className="create-form" onSubmit={(e) => void submit(e)} aria-label="Create room">
      <h1>New room</h1>
      <label>Title
        <input data-testid="room-title" value={title} maxLength={ROOM_TITLE_MAX + 20} onChange={(e) => setTitle(e.target.value)} autoComplete="off" />
      </label>
      <fieldset>
        <legend>Agents in the room</legend>
        {agents.length === 0 ? <p className="hint">No agents yet. You can add them later.</p> : null}
        {agents.map((a) => (
          <label key={a.id} className="check"><input type="checkbox" checked={chosen.includes(a.id)} onChange={() => toggle(a.id)} />{a.name}</label>
        ))}
      </fieldset>
      {error ? <p data-testid="form-error" role="alert" className="error">{error}</p> : null}
      <div className="actions">
        <button type="button" data-testid="room-create" disabled={!valid || busy} onClick={() => void submit()}>Create</button>
        <button type="button" data-testid="form-cancel" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
