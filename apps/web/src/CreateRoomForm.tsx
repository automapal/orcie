import { useState, type FormEvent } from "react";
import { AgentPicker } from "./AgentPicker";
import { SEQUENTIAL_ROOMS } from "./RoomControls";
import { ROOM_TITLE_MAX, type AgentView, type CreateRoomBody } from "./contract";
import { createErrorText } from "./formError";
import { useT } from "./i18n";

// Create a room (U2), adapted under D38 from the earlier Orcie room dialog: name, the agents to add (none ticked), and how
// replies work.
export function CreateRoomForm({ agents, onCreate, onCancel }: { agents: readonly AgentView[]; onCreate: (body: CreateRoomBody) => Promise<void>; onCancel: () => void }) {
  const tr = useT();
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
    <form className="create-form" onSubmit={(e) => void submit(e)} aria-label={tr("room.create.aria")}>
      <h1>{tr("room.create.title")}</h1>
      <p className="hint">{tr("room.create.lead", { name: agents[0]?.name ?? tr("room.create.exampleName") })}</p>
      {/* #463: only ever opened by the owner, so focus goes straight to the name (by keyboard it was 10 Tabs away at 1280). */}
      <label>{tr("room.create.name")}
        <input data-testid="room-title" autoFocus value={title} maxLength={ROOM_TITLE_MAX + 20} onChange={(e) => setTitle(e.target.value)} autoComplete="off" placeholder={tr("room.create.namePlaceholder")} />
      </label>
      <fieldset className="pick-agents">
        <legend>{tr("room.create.agents")}</legend>
        {agents.length === 0 ? <p className="hint">{tr("room.create.noAgents")}</p> : null}
        <AgentPicker agents={agents.map((a) => ({ id: a.id, name: a.name, status: a.status, role: (a as { profile?: { role?: string } }).profile?.role, org: (a as { org?: { manager?: unknown } }).org }))}
          checked={(id) => chosen.includes(id)} onToggle={toggle} testId="room-pick-agent" idPrefix="room-create" />
      </fieldset>
      {SEQUENTIAL_ROOMS ? <label>{tr("room.create.replies")}
        <select data-testid="room-reply-mode" value={mode} onChange={(e) => setMode(e.target.value === "sequential" ? "sequential" : "parallel")}>
          <option value="parallel">{tr("room.create.parallel")}</option>
          <option value="sequential">{tr("room.create.sequential")}</option>
        </select>
      </label> : null}
      {error ? <p data-testid="form-error" role="alert" className="error">{error}</p> : null}
      <div className="actions">
        <button type="button" data-testid="room-create" disabled={!valid || busy} onClick={() => void submit()}>{tr(busy ? "room.create.creating" : "room.create.submit")}</button>
        <button type="button" data-testid="form-cancel" onClick={onCancel}>{tr("common.cancel")}</button>
      </div>
      {!valid && !busy ? <p className="hint" data-testid="room-create-why">{title.length > ROOM_TITLE_MAX ? tr("room.create.tooLong", { max: ROOM_TITLE_MAX }) : tr("room.create.needName")}</p> : null}
    </form>
  );
}
