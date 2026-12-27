import { useId, useState, type FormEvent } from "react";
import { AgentPicker } from "./AgentPicker";
import { SEQUENTIAL_ROOMS } from "./RoomControls";
import { ROOM_TITLE_MAX, type AgentView, type CreateRoomBody } from "./contract";
import { createErrorText } from "./formError";
import { useT } from "./i18n";
import { ConnectorConsent, connectorOf } from "./ConnectedAgents";
import { useFocusAfter } from "./focusAfter";
import { canFocus } from "./modalFocus";

// Create a room (U2), adapted under D38 from the earlier Orcie room dialog: name, the agents to add (none ticked), and how
// replies work.
export function CreateRoomForm({ agents, onCreate, onCancel }: { agents: readonly AgentView[]; onCreate: (body: CreateRoomBody & { readonly connectorConsent?: readonly string[] }) => Promise<void>; onCancel: () => void }) {
  const tr = useT();
  const [title, setTitle] = useState("");
  const [chosen, setChosen] = useState<readonly string[]>([]);
  const [mode, setMode] = useState<"parallel" | "sequential">("parallel");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const valid = title.length >= 1 && title.length <= ROOM_TITLE_MAX && title.trim().length > 0;
  const tooLong = title.length > ROOM_TITLE_MAX;
  // Rooms a11y [automapal-orcie-fe-3]: the name field is described by the hint under the form and by an error, and is
  // invalid while it is too long. Create turns disabled while it works, and a consent dialog takes focus, so focus goes back
  // to Create after a closed dialog. Cancel puts focus back on what opened the form (the Rooms "+").
  // #276 [automapal-orcie-frontend]: while it works Create is aria-disabled (not disabled), so focus stays on it; a failed
  // Create marks the name invalid, ties the error to it and to Create, and puts focus on the name, which reads the error.
  const ids = useId();
  const whyId = `${ids}-why`, errorId = `${ids}-error`;
  const focusAfter = useFocusAfter();
  const [opener] = useState(() => { const at = typeof document === "undefined" ? null : document.activeElement; return at instanceof HTMLElement && at !== document.body ? at : null; });
  function cancel() {
    onCancel();
    setTimeout(() => { const at = document.activeElement; if ((!at || at === document.body) && canFocus(opener)) opener.focus(); }, 0);
  }

  // #229 slice 2: each ticked connected agent is asked about in turn (the room's messages go to its service); Cancel on any
  // of them creates nothing and leaves the form as it was.
  const connected = chosen.flatMap((id) => { const a = agents.find((x) => x.id === id); const c = connectorOf(a); return a && c ? [{ id, name: a.name, service: c.service }] : []; });
  const [asking, setAsking] = useState<number | undefined>(undefined);
  function submit(e?: FormEvent) {
    e?.preventDefault();
    if (!valid || busy) return;
    if (connected.length > 0) { setError(undefined); setAsking(0); return; }
    void create();
  }
  async function create() {
    setAsking(undefined);
    focusAfter({ testid: "room-create" });
    setBusy(true);
    setError(undefined);
    const consent = connected.length > 0 ? { connectorConsent: connected.map((c) => c.id) } : {};
    try { await onCreate({ title, agentIds: chosen, ...(mode === "sequential" ? { replyMode: mode } : {}), ...consent }); }
    catch (err) { setError(createErrorText(err, "room")); focusAfter({ testid: "room-title" }); }
    finally { setBusy(false); }
  }
  const ask = asking !== undefined ? connected[asking] : undefined;
  const toggle = (id: string) => setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]));
  return (
    <form className="create-form" onSubmit={submit} aria-label={tr("room.create.aria")}>
      <h1>{tr("room.create.title")}</h1>
      <p className="hint">{tr("room.create.lead", { name: agents[0]?.name ?? tr("room.create.exampleName") })}</p>
      {/* #463: only ever opened by the owner, so focus goes straight to the name (by keyboard it was 10 Tabs away at 1280). */}
      <label>{tr("room.create.name")}
        <input data-testid="room-title" autoFocus aria-invalid={tooLong || !!error || undefined}
          aria-describedby={[!valid && !busy ? whyId : undefined, error ? errorId : undefined].filter(Boolean).join(" ") || undefined} value={title} maxLength={ROOM_TITLE_MAX + 20} onChange={(e) => { setTitle(e.target.value); setError(undefined); }} autoComplete="off" placeholder={tr("room.create.namePlaceholder")} />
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
      {error ? <p id={errorId} data-testid="form-error" role="alert" className="error">{error}</p> : null}
      <div className="actions">
        <button type="button" data-testid="room-create" disabled={!valid && !busy}
          aria-disabled={busy || undefined} aria-describedby={error ? errorId : undefined} onClick={() => submit()}>{tr(busy ? "room.create.creating" : "room.create.submit")}</button>
        <button type="button" data-testid="form-cancel" onClick={cancel}>{tr("common.cancel")}</button>
      </div>
      {ask ? <ConnectorConsent key={ask.id} agentName={ask.name} service={ask.service} where={{ kind: "room", name: title.trim() }}
        onCancel={() => { setAsking(undefined); focusAfter({ testid: "room-create" }); }}
        onConfirm={() => { if (asking! + 1 < connected.length) setAsking(asking! + 1); else void create(); }} /> : null}
      {!valid && !busy ? <p id={whyId} className="hint" data-testid="room-create-why">{tooLong ? tr("room.create.tooLong", { max: ROOM_TITLE_MAX }) : tr("room.create.needName")}</p> : null}
    </form>
  );
}
