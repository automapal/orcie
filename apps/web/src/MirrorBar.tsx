import { useState } from "react";
import { AgentPicker, type PickableAgent } from "./AgentPicker";
import type { MirrorEnd, MirrorInfo } from "./contract";
import { ApiError } from "./api";

export type MirrorView = MirrorInfo;

const REMOVED_LINE = "This agent was removed from this room and can't be added back yet.";

const ENDED: Readonly<Record<MirrorEnd, string>> = {
  left: "You left this shared room.", removed: "The host removed your Orcie from this shared room.",
  room_ended: "The host ended this shared room.", pairing_cut: "The pairing with the host was cut.",
};

/**
 * The only controls on a mirror. There is no message box: the guest owner never posts into the host's room, and the
 * server refuses it anyway. "Add my agent" doubles as accepting the share. The UI is not the security boundary.
 */
export function MirrorBar({ mirror, myAgents, onAdd, onRemove, onLeave }: {
  mirror: MirrorView; myAgents: readonly PickableAgent[];
  onAdd: (agentId: string) => Promise<void>; onRemove: (agentId: string) => Promise<void>; onLeave: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string>();
  const added = new Set((mirror.agents).map((a) => a.agentId));
  const ended = mirror.state === "ended";
  const run = async (f: () => Promise<void>, fail: string) => {
    setBusy(true); setErr(undefined);
    try { await f(); setOpen(false); } catch (e) { setErr(e instanceof ApiError && e.status === 409 && e.code === "agent_removed" ? REMOVED_LINE : fail); } finally { setBusy(false); }
  };
  return (
    <div className="mirror-bar" data-testid="mirror-bar" role="status">
      <p className="mirror-line" data-testid="mirror-line">
        {ended ? <>{ENDED[mirror.ended ?? "room_ended"]} You can read what was said; nothing more arrives. (Room from {mirror.hostOrg}.)</>
          : <>Shared room from {mirror.hostOrg}. You can read it. You can't post here. Agents you add are listed for the host but don't reply yet.</>}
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
          <button type="button" className="primary" data-testid="mirror-add" aria-expanded={open} disabled={busy} onClick={() => setOpen((v) => !v)}>Add my agent</button>
          <button type="button" data-testid="mirror-leave" disabled={busy} onClick={() => void run(onLeave, "Couldn't leave. Try again.")}>Leave</button>
        </div>
      ) : null}
      {open && !ended ? (
        <div className="mirror-picker" data-testid="mirror-picker">
          {myAgents.filter((a) => !added.has(a.id)).length === 0 ? <p className="pop-hint">All your agents are already here.</p>
            : <AgentPicker agents={myAgents.filter((a) => !added.has(a.id))} checked={() => false} testId="mirror-pick" idPrefix="mirror-pick" disabled={busy}
                onToggle={(id) => void run(() => onAdd(id), "Couldn't add that agent. Try again.")} />}
        </div>
      ) : null}
      {err ? <p className="error" role="alert" data-testid="mirror-error">{err}</p> : null}
    </div>
  );
}
