import { useState, type ReactNode } from "react";
import { AgentPicker, type PickableAgent } from "./AgentPicker";
import type { MirrorEnd, MirrorInfo } from "./contract";
import { ApiError } from "./api";
import { notShareableText } from "./NoSharedRooms";

export type MirrorView = MirrorInfo;

const REMOVED_LINE = "This agent was removed from this room and can't be added back yet.";

const ENDED: Readonly<Record<MirrorEnd, string>> = {
  left: "You left this shared room.", removed: "The host removed your Orcie from this shared room.",
  room_ended: "The host ended this shared room.", pairing_cut: "The pairing with the host was cut.",
};

/**
 * The controls on a mirror. D105: the guest owner posts in the host's room as a person from this Orcie (`room.post`), so
 * an active mirror has a message box (text only: no threads, no files); an ended one has none. "Add my agent" doubles as
 * accepting the share. The UI is not the security boundary: the host stamps the sender and caps the rate.
 */
export function MirrorBar({ mirror, myAgents, onAdd, onRemove, onLeave, composer, hiddenNote }: {
  mirror: MirrorView; myAgents: readonly PickableAgent[];
  /** D119: why some of my agents aren't listed (set to "Don't add to shared rooms"). */
  hiddenNote?: string | undefined;
  onAdd: (agentId: string) => Promise<void>; onRemove: (agentId: string) => Promise<void>; onLeave: () => Promise<void>;
  /** The message box, shown under the bar while the mirror is active. */
  composer?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  // Commander's 390 check: once the owner has an agent here, the bar folds to one line with ⋯ so the chat keeps its room.
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const added = new Set((mirror.agents).map((a) => a.agentId));
  const ended = mirror.state === "ended";
  const folded = !ended && mirror.agents.length > 0 && !more;
  const run = async (f: () => Promise<void>, fail: string, agentId?: string) => {
    setBusy(true); setErr(undefined);
    try { await f(); setOpen(false); } catch (e) { setErr(e instanceof ApiError && e.status === 409 && e.code === "agent_removed" ? REMOVED_LINE : notShareableText(e, myAgents.find((a) => a.id === agentId)?.name) ?? fail); } finally { setBusy(false); }
  };
  return (
    <div className="mirror-bar" data-testid="mirror-bar">
      {folded ? (
        <div className="mirror-fold">
          <p className="mirror-line grow" data-testid="mirror-line" role="status">Your agents here: {mirror.agents.map((a) => a.name).join(", ")}</p>
          <button type="button" className="mirror-more" data-testid="mirror-more" aria-expanded={false} aria-label="Shared room controls" title="Shared room controls" onClick={() => setMore(true)}>⋯</button>
        </div>
      ) : <>
      <p className="mirror-line" data-testid="mirror-line" role="status">
        {ended ? <>{ENDED[mirror.ended ?? "room_ended"]} You can read what was said; nothing more arrives. (Room from {mirror.hostOrg}.)</>
          : <>Shared room from {mirror.hostOrg}. What you post here goes to their room, marked as from your Orcie.</>}
      </p>
      {!ended && mirror.agents.length > 0 ? (
        <ul className="mirror-added" data-testid="mirror-added" aria-label="Your agents here">
          {mirror.agents.map((a) => (
            <li key={a.agentId}><span className="grow">{a.name}</span>
              <button type="button" data-testid="mirror-remove" aria-label={`Remove ${a.name}`} disabled={busy} onClick={() => void run(() => onRemove(a.agentId), "Couldn't remove that agent. Try again.")}>Remove</button></li>
          ))}
        </ul>
      ) : null}
      {!ended ? (
        <div className="mirror-actions">
          <button type="button" className="primary" data-testid="mirror-add" aria-expanded={open} disabled={busy} onClick={() => { setMore(true); setOpen((v) => !v); }}>Add my agent</button>
          {mirror.agents.length > 0 ? <button type="button" data-testid="mirror-less" onClick={() => { setMore(false); setOpen(false); }}>Done</button> : null}
          <button type="button" data-testid="mirror-leave" disabled={busy} onClick={() => void run(onLeave, "Couldn't leave. Try again.")}>Leave</button>
        </div>
      ) : null}
      {open && !ended ? (
        <div className="mirror-picker" data-testid="mirror-picker">
          {myAgents.filter((a) => !added.has(a.id)).length === 0 ? (hiddenNote ? null : <p className="pop-hint">All your agents are already here.</p>)
            : <AgentPicker agents={myAgents.filter((a) => !added.has(a.id))} checked={() => false} testId="mirror-pick" idPrefix="mirror-pick" disabled={busy}
                onToggle={(id) => void run(() => onAdd(id), "Couldn't add that agent. Try again.", id)} />}
          {hiddenNote ? <p className="pop-hint" data-testid="mirror-picker-hidden">{hiddenNote}</p> : null}
        </div>
      ) : null}
      {err ? <p className="error" role="alert" data-testid="mirror-error">{err}</p> : null}
      </>}
      {!ended && composer ? <div className="mirror-composer">{composer}</div> : null}
    </div>
  );
}
