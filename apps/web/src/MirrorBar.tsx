import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useFocusAfter } from "./focusAfter";
import { AgentPicker, type PickableAgent } from "./AgentPicker";
import { StatusDot } from "./Avatar";
import type { MirrorEnd, MirrorInfo } from "./contract";
import { ApiError, type ExternalGrant } from "./api";
import { MirrorGrant } from "./MirrorGrant";
import { notShareableText } from "./NoSharedRooms";
import type { HostAgentActivity, MirrorHostActivityView } from "./roomActivity";
import { usePopover } from "./RoomControls";
import { remoteActivityText, uiStatus } from "./status";
import { useT, type TKey } from "./i18n";
import { Icon } from "./Icons";

export type MirrorView = MirrorInfo & MirrorHostActivityView;

/** #484 [automapal-orcie-fe-3]: the id of the "text only, no files" note under the mirror's message box; the box is described by it. */
export const MIRROR_TEXT_ONLY_ID = "mirror-text-only";

const ENDED: Readonly<Record<MirrorEnd, TKey>> = {
  left: "mirror.ended.left", removed: "mirror.ended.removed",
  room_ended: "mirror.ended.room_ended", pairing_cut: "mirror.ended.pairing_cut",
};

/**
 * The compact notice under a mirror's messages. The add/remove/leave controls live in the room header's menu
 * (`MirrorControls`), so no standing button row sits above the composer. D105: an active mirror also has a message
 * box (text only: no threads, no files); an ended one has none. The UI is not the security boundary: the host stamps
 * the sender and caps the rate.
 */
export function MirrorBar({ mirror, composer }: { mirror: MirrorView; composer?: ReactNode }) {
  const tr = useT();
  const ended = mirror.state === "ended";
  const active = tr("mirror.active", { org: mirror.hostOrg });
  const detail = mirror.agents.length === 0
    ? tr("mirror.addHint")
    : tr("mirror.yours", { names: mirror.agents.map((a) => a.name).join(tr("mirror.listSep")) });
  return (
    <div className="mirror-bar" data-testid="mirror-bar">
      <p className="mirror-line" data-testid="mirror-line" role="status">
        {ended ? endedLine(tr(ENDED[mirror.ended ?? "room_ended"]), tr("mirror.endedRest", { org: mirror.hostOrg })) : (
          <>
            {active}{/[。！？]$/.test(active) ? "" : " "}<span className="mirror-sub">{detail}</span>
          </>
        )}
      </p>
      {!ended && composer ? <div className="mirror-composer">{composer}
        <p id={MIRROR_TEXT_ONLY_ID} className="mirror-text-only" data-testid="mirror-text-only">{tr("mirror.textOnly")}</p></div> : null}
    </div>
  );
}

/**
 * The mirrored room's header menu. "Agents in this room…" opens the host agents' activity, our own agents here (with
 * Remove), Add my agent (with its picker), Done and Leave. [automapal-orcie-fe-4]
 * Owner #617: once the mirror has ended (we left, or the host ended it) the ⋯ menu gives way to one header button, Archive (or Unarchive),
 * so the read-only copy can leave the sidebar like any room. [automapal-orcie-lead]
 */
export function MirrorControls({ mirror, hostAgents, myAgents, onAdd, onRemove, onLeave, hiddenNote, archived = false, onArchive, grant }: {
  mirror: MirrorView; myAgents: readonly PickableAgent[];
  /** C4 #359: the host's own agents in this room with their live state and tool label; absent or idle shows no words. */
  hostAgents?: readonly HostAgentActivity[] | undefined;
  /** D119: why some of my agents aren't listed (set to "Don't add to shared rooms"). */
  hiddenNote?: string | undefined;
  onAdd: (agentId: string) => Promise<void>; onRemove: (agentId: string) => Promise<void>; onLeave: () => Promise<void>;
  /** Owner #617: whether the (ended) mirror is archived, and how to archive or unarchive it. */
  archived?: boolean; onArchive?: ((archived: boolean) => Promise<void>) | undefined;
  /** byo-agents §9.6 [automapal-orcie-frontend]: my bring-your-own agents' discuss/execute grant in this room (others have none). */
  grant?: { isExternal: (agentId: string) => boolean; load: (agentId: string) => Promise<ExternalGrant>; save: (agentId: string, grant: ExternalGrant) => Promise<ExternalGrant> } | undefined;
}) {
  const tr = useT();
  const pop = usePopover();
  const addRef = useRef<HTMLButtonElement>(null);
  const [view, setView] = useState<"menu" | "agents">("menu");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [err, setErr] = useState<string>();
  const wrap = useRef<HTMLDivElement>(null);
  const focusAfter = useFocusAfter(wrap);
  const hostTitleId = useId();
  const pickerId = useId();
  const ended = mirror.state === "ended";
  // Stable per agent, so a re-render doesn't load the grant again.
  const grantFns = useRef(new Map<string, { load: () => Promise<ExternalGrant>; save: (g: ExternalGrant) => Promise<ExternalGrant> }>());
  const grantRef = useRef(grant); grantRef.current = grant;
  const grantFor = (id: string) => {
    let f = grantFns.current.get(id);
    if (!f) { f = { load: () => grantRef.current!.load(id), save: (g) => grantRef.current!.save(id, g) }; grantFns.current.set(id, f); }
    return f;
  };
  const grantLoad = (id: string) => grantFor(id).load;
  const grantSave = (id: string) => grantFor(id).save;
  const added = new Set((mirror.agents).map((a) => a.agentId));
  useEffect(() => {
    if (!pop.open) { setView("menu"); setOpen(false); setErr(undefined); }
  }, [pop.open]);
  useEffect(() => { if (pop.open && view === "agents") addRef.current?.focus(); }, [pop.open, view]);
  if (ended && !onArchive) return null;
  // [automapal-orcie-frontend] #216: `focus` is where keyboard focus goes once the action worked and its control is gone
  // (a removed agent's Remove, the closed picker, the menu after Leave) or was disabled while busy. A failure keeps it on
  // the control, which is enabled again next to the error.
  // [automapal-orcie-fe-3] lead #343: busy controls are aria-disabled, not disabled (native disabled drops focus to the page in
  // a real browser, so a failure left focus nowhere); a press while busy does nothing.
  const run = async (f: () => Promise<void>, fail: string, agentId?: string, after?: () => void, focus = "mirror-add") => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setErr(undefined);
    try { await f(); setOpen(false); after?.(); focusAfter({ testid: focus }); }
    catch (e) { setErr(e instanceof ApiError && e.status === 409 && e.code === "agent_removed" ? tr("mirror.removedLine") : notShareableText(e, myAgents.find((a) => a.id === agentId)?.name) ?? fail); }
    finally { busyRef.current = false; setBusy(false); }
  };
  // #216: Escape first closes the picker (focus back on Add my agent); with no picker open it closes the menu as before,
  // and the popover hands focus back to the ⋯ button.
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.defaultPrevented || !open) return;
    e.preventDefault(); e.stopPropagation();
    setOpen(false); addRef.current?.focus();
  };
  // Owner #617: an ended mirror has no ⋯ menu (nothing to add, remove or leave); one header button archives or unarchives it.
  if (ended && onArchive) return (
    <div className="room-controls mirror-room-controls" ref={wrap}>
      <button type="button" className="hdr-btn" data-testid="room-archive" aria-disabled={busy} title={archived ? undefined : tr("room.menu.archiveHint")}
        onClick={() => void run(() => onArchive(!archived), tr("mirror.err.archive"), undefined, undefined, "room-archive")}>
        {tr(archived ? "room.menu.unarchive" : "room.menu.archive")}
      </button>
      {err ? <p className="error" role="alert" data-testid="mirror-error">{err}</p> : null}
    </div>
  );
  return (
    <div className="room-controls mirror-room-controls" ref={wrap}>
      <div className="hdr-pop" ref={pop.box}>
        <button type="button" className="hdr-btn" data-testid="mirror-menu" aria-label={tr("mirror.controls")} title={tr("mirror.controls")}
          aria-expanded={pop.open} onClick={() => {
            setErr(undefined);
            if (!pop.open) { setView("menu"); setOpen(false); }
            pop.setOpen((v) => !v);
          }}><Icon name="more" /></button>
        {pop.open ? (
          <div className="pop mirror-pop" role="dialog" aria-label={view === "agents" ? tr("room.agents.dialog") : tr("mirror.controls")} data-testid="mirror-menu-panel" onKeyDown={onKey}>
            {view === "menu" ? (
              <button type="button" className="pop-action" data-testid="mirror-menu-agents" onClick={() => { setErr(undefined); setView("agents"); }}>{tr("mirror.menu.agents")}</button>
            ) : (
              <div className="mirror-controls" data-testid="mirror-controls">
                <p className="pop-hint mirror-controls-title" data-testid="mirror-controls-title">{tr("room.agents.dialog")}</p>
                {hostAgents && hostAgents.length > 0 ? (
                  <div className="mirror-host-group">
                    <p className="mirror-host-title" id={hostTitleId} data-testid="mirror-host-title">{tr("mirror.hostAgentsLabel", { org: mirror.hostOrg })}</p>
                    <ul className="mirror-host" data-testid="mirror-host-activity" aria-labelledby={hostTitleId}>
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
                {mirror.agents.length > 0 ? (
                  <ul className="mirror-added" data-testid="mirror-added" aria-label={tr("mirror.yoursLabel")}>
                    {mirror.agents.map((a) => (
                      <li key={a.agentId} data-agent={a.agentId}><span className="grow">{a.name}</span>
                        <button type="button" data-testid="mirror-remove" aria-label={tr("mirror.removeLabel", { name: a.name })} aria-disabled={busy} onClick={() => void run(() => onRemove(a.agentId), tr("mirror.err.remove"))}>{tr("mirror.remove")}</button>
                        {grant?.isExternal(a.agentId) ? <MirrorGrant agentName={a.name} load={grantLoad(a.agentId)} save={grantSave(a.agentId)} /> : null}</li>
                    ))}
                  </ul>
                ) : null}
                <div className="mirror-actions">
                  <button ref={addRef} type="button" className="primary" data-testid="mirror-add" aria-expanded={open} aria-controls={open ? pickerId : undefined} aria-disabled={busy} onClick={() => { if (!busyRef.current) setOpen((v) => !v); }}>{tr("mirror.add")}</button>
                  <button type="button" data-testid="mirror-less" onClick={() => { setOpen(false); setView("menu"); pop.setOpen(false); }}>{tr("mirror.done")}</button>
                  <button type="button" data-testid="mirror-leave" aria-disabled={busy} onClick={() => void run(onLeave, tr("mirror.err.leave"), undefined, () => pop.setOpen(false), onArchive ? "room-archive" : "mirror-menu")}>{tr("mirror.leave")}</button>
                </div>
                {open ? (
                  <div className="mirror-picker" id={pickerId} data-testid="mirror-picker">
                    {myAgents.filter((a) => !added.has(a.id)).length === 0 ? (hiddenNote ? null : <p className="pop-hint">{tr("mirror.allHere")}</p>)
                      : <AgentPicker agents={myAgents.filter((a) => !added.has(a.id))} checked={() => false} testId="mirror-pick" idPrefix="mirror-pick" disabled={busy}
                          onToggle={(id) => void run(() => onAdd(id), tr("mirror.err.add"), id)} />}
                    {hiddenNote ? <p className="pop-hint" data-testid="mirror-picker-hidden">{hiddenNote}</p> : null}
                  </div>
                ) : null}
                {err ? <p className="error" role="alert" data-testid="mirror-error">{err}</p> : null}
              </div>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** Join the two ended sentences; CJK full stops carry their own spacing, so no extra space after them. */
export function endedLine(first: string, rest: string): string {
  return /[。！？]$/.test(first) ? first + rest : first + " " + rest;
}
