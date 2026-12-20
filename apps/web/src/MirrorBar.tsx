import { useState, type ReactNode } from "react";
import { AgentPicker, type PickableAgent } from "./AgentPicker";
import { StatusDot } from "./Avatar";
import type { MirrorEnd, MirrorInfo } from "./contract";
import { ApiError } from "./api";
import { notShareableText } from "./NoSharedRooms";
import type { HostAgentActivity, MirrorHostActivityView } from "./roomActivity";
import { remoteActivityText, uiStatus } from "./status";
import { useT, type TKey } from "./i18n";
import { Icon } from "./Icons";

export type MirrorView = MirrorInfo & MirrorHostActivityView;

const ENDED: Readonly<Record<MirrorEnd, TKey>> = {
  left: "mirror.ended.left", removed: "mirror.ended.removed",
  room_ended: "mirror.ended.room_ended", pairing_cut: "mirror.ended.pairing_cut",
};

/**
 * The controls on a mirror. D105: the guest owner posts in the host's room as a person from this Orcie (`room.post`), so
 * an active mirror has a message box (text only: no threads, no files); an ended one has none. "Add my agent" doubles as
 * accepting the share. The UI is not the security boundary: the host stamps the sender and caps the rate.
 */
export function MirrorBar({ mirror, hostAgents, myAgents, onAdd, onRemove, onLeave, composer, hiddenNote }: {
  mirror: MirrorView; myAgents: readonly PickableAgent[];
  /** C4 #359: the host's own agents in this room with their live state and tool label; absent or idle shows no words. */
  hostAgents?: readonly HostAgentActivity[] | undefined;
  /** D119: why some of my agents aren't listed (set to "Don't add to shared rooms"). */
  hiddenNote?: string | undefined;
  onAdd: (agentId: string) => Promise<void>; onRemove: (agentId: string) => Promise<void>; onLeave: () => Promise<void>;
  /** The message box, shown under the bar while the mirror is active. */
  composer?: ReactNode;
}) {
  const tr = useT();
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
    try { await f(); setOpen(false); } catch (e) { setErr(e instanceof ApiError && e.status === 409 && e.code === "agent_removed" ? tr("mirror.removedLine") : notShareableText(e, myAgents.find((a) => a.id === agentId)?.name) ?? fail); } finally { setBusy(false); }
  };
  return (
    <div className="mirror-bar" data-testid="mirror-bar">
      {hostAgents && hostAgents.length > 0 ? (
        <div className="mirror-host-group">
        <p className="mirror-host-title" id="mirror-host-title" data-testid="mirror-host-title">{tr("mirror.hostAgentsLabel", { org: mirror.hostOrg })}</p>
        <ul className="mirror-host" data-testid="mirror-host-activity" aria-labelledby="mirror-host-title">
          {hostAgents.map((h) => {
            const text = remoteActivityText(h.activity.state, h.activity.tool);
            return (
              <li key={h.agentId} data-testid="mirror-host-agent" data-agent={h.agentId} data-state={h.activity.state}>
                <StatusDot status={uiStatus(h.activity.state)} />
                <span className="mirror-host-name">{h.name ?? tr("mirror.hostAgent", { org: mirror.hostOrg })}</span>
                {text ? <span className="mirror-host-tool" data-testid="mirror-host-tool">{text}</span> : null}
              </li>
            );
          })}
        </ul>
        </div>
      ) : null}
      {folded ? (
        <div className="mirror-fold">
          <p className="mirror-line grow" data-testid="mirror-line" role="status">{tr("mirror.yours", { names: mirror.agents.map((a) => a.name).join(tr("mirror.listSep")) })}</p>
          <button type="button" className="mirror-more" data-testid="mirror-more" aria-expanded={false} aria-label={tr("mirror.controls")} title={tr("mirror.controls")} onClick={() => setMore(true)}><Icon name="more" /></button>
        </div>
      ) : <>
      <p className="mirror-line" data-testid="mirror-line" role="status">
        {ended ? endedLine(tr(ENDED[mirror.ended ?? "room_ended"]), tr("mirror.endedRest", { org: mirror.hostOrg }))
          : <>{tr("mirror.active", { org: mirror.hostOrg })}</>}
      </p>
      {!ended && mirror.agents.length > 0 ? (
        <ul className="mirror-added" data-testid="mirror-added" aria-label={tr("mirror.yoursLabel")}>
          {mirror.agents.map((a) => (
            <li key={a.agentId}><span className="grow">{a.name}</span>
              <button type="button" data-testid="mirror-remove" aria-label={tr("mirror.removeLabel", { name: a.name })} disabled={busy} onClick={() => void run(() => onRemove(a.agentId), tr("mirror.err.remove"))}>{tr("mirror.remove")}</button></li>
          ))}
        </ul>
      ) : null}
      {!ended ? (
        <div className="mirror-actions">
          <button type="button" className="primary" data-testid="mirror-add" aria-expanded={open} disabled={busy} onClick={() => { setMore(true); setOpen((v) => !v); }}>{tr("mirror.add")}</button>
          {mirror.agents.length > 0 ? <button type="button" data-testid="mirror-less" onClick={() => { setMore(false); setOpen(false); }}>{tr("mirror.done")}</button> : null}
          <button type="button" data-testid="mirror-leave" disabled={busy} onClick={() => void run(onLeave, tr("mirror.err.leave"))}>{tr("mirror.leave")}</button>
        </div>
      ) : null}
      {open && !ended ? (
        <div className="mirror-picker" data-testid="mirror-picker">
          {myAgents.filter((a) => !added.has(a.id)).length === 0 ? (hiddenNote ? null : <p className="pop-hint">{tr("mirror.allHere")}</p>)
            : <AgentPicker agents={myAgents.filter((a) => !added.has(a.id))} checked={() => false} testId="mirror-pick" idPrefix="mirror-pick" disabled={busy}
                onToggle={(id) => void run(() => onAdd(id), tr("mirror.err.add"), id)} />}
          {hiddenNote ? <p className="pop-hint" data-testid="mirror-picker-hidden">{hiddenNote}</p> : null}
        </div>
      ) : null}
      {err ? <p className="error" role="alert" data-testid="mirror-error">{err}</p> : null}
      </>}
      {!ended && composer ? <div className="mirror-composer">{composer}</div> : null}
    </div>
  );
}

/** Join the two ended sentences; CJK full stops carry their own spacing, so no extra space after them. */
export function endedLine(first: string, rest: string): string {
  return /[。！？]$/.test(first) ? first + rest : first + " " + rest;
}
