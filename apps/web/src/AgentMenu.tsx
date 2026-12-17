// The agent menu (web-ui-parity U4): Restart and Lay off, owner only, from the agent's DM header and the org chart.
// Lay off needs the agent's exact name typed (the server checks it again) and can pack the agent's files first.
// Adapted under D38 from the earlier Orcie Manage menu and its lay-off dialog: plain JSX and CSS classes only.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { ApiError } from "./api";
import type { ResourceHostView } from "./contract";
import { ResourcesDialog, type AgentSize, type ResourcesLoad, type SizeChange } from "./ResourcesDialog";
import { LimitsDialog } from "./LimitsDialog";
import type { AgentLimitsView } from "./contract";
import { DenyDialog, TokenPanel, externalErrorText, type DenyChoice } from "./ExternalAgent";
import { NO_SHARED_TEXT, useNoSharedRooms } from "./NoSharedRooms";
import { forbiddenText } from "./notEncrypted";

export interface MenuAgent { readonly id: string; readonly name: string; readonly role?: string; readonly autonomy?: "off" | "supervised" | "autonomous" | undefined; readonly size?: AgentSize | undefined; readonly kind?: "container" | "external" | "host" | undefined; readonly providerId?: string | undefined;
  /** D100: set while a move to another provider runs. */
  readonly providerSwitch?: { readonly providerId: string; readonly stage: "waiting" | "restarting" } | undefined;
  /** Its web browser is on (D100: lost on a provider other than Claude). */
  readonly browser?: boolean | undefined;
  /** D119: set to "Don't add to shared rooms". */
  readonly noSharedRooms?: boolean | undefined }

export interface AgentMenuActions {
  readonly onProfile?: (() => void) | undefined;
  /** Opens this agent's reminders and promises (U7). */
  readonly onReminders?: ((agentId: string) => void) | undefined;
  /** Sets the agent's autonomy (U8). Autonomous is not available yet. */
  readonly onAutonomy?: ((agentId: string, level: "off" | "supervised") => Promise<void>) | undefined;
  /** Changes the agent's CPU and memory (D33); with the machine's bounds for the dialog. */
  readonly onResources?: ((agentId: string, change: SizeChange) => Promise<{ warning?: string }>) | undefined;
  /** P0: the bounds, and the models of this agent's own provider only. */
  readonly loadResources?: ((providerId: string | undefined) => Promise<ResourcesLoad>) | undefined;
  /** Pause and daily limits (spec 06.2). */
  readonly limits?: {
    load: (agentId: string) => Promise<AgentLimitsView>;
    save: (agentId: string, l: { dailyTokens?: number | null; dailyActions?: number | null }) => Promise<AgentLimitsView>;
    pause: (agentId: string, on: boolean) => Promise<AgentLimitsView>;
  } | undefined;
  /** X (spec 07.5): token actions for an external agent. */
  readonly external?: {
    rotate: (agentId: string) => Promise<string>;
    revoke: (agentId: string) => Promise<void>;
    endpoint: () => Promise<string | null>;
    loadDeny: (agentId: string) => Promise<readonly string[]>;
    saveDeny: (agentId: string, ids: readonly string[]) => Promise<readonly string[]>;
    /** Agents it could be kept from: every other agent, HR included (commander: HR sits in rooms like any agent). */
    others: (agentId: string) => readonly DenyChoice[];
  } | undefined;
  /** D119: `on` false switches "Don't add to shared rooms" on; `leave` once the owner confirmed the list (ApiError agent_in_shared_rooms). */
  readonly onSharedRooms?: ((agentId: string, on: boolean, leave: boolean) => Promise<void>) | undefined;
  readonly onRestart: (agentId: string) => Promise<void>;
  readonly onLayoff: (agentId: string, confirm: string, archive: boolean) => Promise<{ archive?: string }>;
}

/** Text for a refused action, written here; the server's words are never shown. */
export function agentActionErrorText(e: unknown, what: "restart" | "layoff"): string {
  if (e instanceof ApiError) {
    if (e.code === "confirm_mismatch") return "The name doesn't match. Type the agent's name exactly.";
    if (e.code === "hr") return "HR can't be laid off.";
    if (e.status === 404) return "That agent was not found. It may already have been laid off.";
    if (e.status === 403 || e.status === 401) return forbiddenText(e);
    if (e.status === 503) return "The agent's container could not be restarted. Check that Docker is running, then try again.";
    if (e.status === 500 && what === "layoff") return "The archive could not be made, so nothing was changed.";
  }
  return what === "restart" ? "Could not restart. Try again." : "Could not lay off. Try again.";
}

export function LayoffDialog({ agent, onLayoff, onClose, onDone }: {
  agent: MenuAgent; onLayoff: AgentMenuActions["onLayoff"]; onClose: () => void; onDone: (archive: string | undefined) => void;
}) {
  const [typed, setTyped] = useState("");
  const external = agent.kind === "external";
  // D114: a host agent has no container, so there are no files of its own to archive; its folder is the owner's and stays.
  const host = agent.kind === "host";
  const [archive, setArchive] = useState(!external && !host);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) onClose(); };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [busy, onClose]);
  const matches = typed === agent.name;
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!matches || busy) return;
    setBusy(true); setError(undefined);
    try { const r = await onLayoff(agent.id, typed, archive); onDone(r.archive); }
    catch (err) { setError(agentActionErrorText(err, "layoff")); setBusy(false); }
  }
  return (
    <div className="modal-backdrop" data-testid="layoff-dialog">
      <form className="modal" role="dialog" aria-modal="true" aria-labelledby="layoff-title" onSubmit={(e) => void submit(e)}>
        <h2 id="layoff-title">Lay off {agent.name}?</h2>
        {external ? (
          <p>This revokes {agent.name}'s token now, so the remote client can't connect again, and removes it from every room. Its messages stay. This can't be undone.</p>
        ) : host ? (
          <p data-testid="layoff-host">{agent.name}'s session on this Mac ends at once and it is removed from every room. Its messages stay, and its folder is left as it is. This can't be undone.</p>
        ) : (
          <>
            <p>{agent.name} stops working at once and is removed from every room. Its messages stay, and it is never woken again. This can't be undone.</p>
            <label className="check">
              <input type="checkbox" data-testid="layoff-archive" checked={archive} onChange={(e) => setArchive(e.target.checked)} />
              Keep a copy of its files (an archive in Orcie's data folder)
            </label>
          </>
        )}
        <label>Type <b>{agent.name}</b> to confirm
          <input ref={input} data-testid="layoff-confirm" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
        </label>
        {error ? <p className="error" role="alert" data-testid="layoff-error">{error}</p> : null}
        <div className="modal-actions">
          <button type="button" data-testid="layoff-cancel" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="danger" data-testid="layoff-submit" disabled={!matches || busy}>{busy ? "Laying off…" : "Lay off"}</button>
        </div>
      </form>
    </div>
  );
}

/** The "⋯" button with the menu. HR gets Profile and Restart only. */
/** In a DM header the menu reads "Manage" with Restart beside it, as the earlier Orcie header (L2); on org chart cards it is a compact "⋯". */
export function AgentMenu({ agent, actions, onLaidOff, showRestart = false, compact = false }: { agent: MenuAgent; actions: AgentMenuActions; onLaidOff: (archive: string | undefined) => void; showRestart?: boolean; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  const [layoff, setLayoff] = useState(false);
  const [resources, setResources] = useState(false);
  const [limits, setLimits] = useState(false);
  const [note, setNote] = useState<{ text: string; error: boolean } | undefined>(undefined);
  const [restarting, setRestarting] = useState(false);
  const [shownToken, setShownToken] = useState<{ token: string; endpoint: string | null } | undefined>(undefined);
  const [revoking, setRevoking] = useState(false);
  const [denyOpen, setDenyOpen] = useState(false);
  const external = agent.kind === "external";
  const shared = useNoSharedRooms(agent.name, agent.noSharedRooms === true, (on, leave) => actions.onSharedRooms ? actions.onSharedRooms(agent.id, on, leave) : Promise.resolve(), setNote);
  const denyLoad = useCallback(() => actions.external!.loadDeny(agent.id), [actions.external, agent.id]);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<CSSProperties | undefined>(undefined);
  // The menu floats over the page (fixed), placed by its button and kept inside the window: it opens upward when there is
  // more room above, slides sideways rather than under the sidebar, and scrolls when taller than the window. Inside a
  // scrolling page (the org chart) an absolute menu was cut off by the page's edges.
  useLayoutEffect(() => {
    if (!open) { setPlace(undefined); return; }
    const fit = () => {
      const b = button.current?.getBoundingClientRect(), m = list.current;
      if (!b || !m) return;
      const gap = 8, vw = window.innerWidth, vh = window.innerHeight;
      // Stay inside the page area (right of the sidebar) when it is wide enough, else inside the window.
      const pane = button.current?.closest("main")?.getBoundingClientRect();
      const lo = pane && pane.width >= m.offsetWidth + 2 * gap ? pane.left + gap : gap;
      const w = Math.min(m.offsetWidth, vw - lo - gap), h = m.scrollHeight;
      const left = Math.max(lo, Math.min(b.right - w, vw - w - gap));
      const below = vh - b.bottom - gap - 4, above = b.top - gap - 4;
      const down = h <= below || below >= above;
      const room = Math.max(120, down ? below : above);
      const top = down ? b.bottom + 4 : Math.max(gap, b.top - 4 - Math.min(h, room));
      setPlace({ position: "fixed", left, top, right: "auto", width: w, maxHeight: room });
    };
    fit();
    window.addEventListener("resize", fit); window.addEventListener("scroll", fit, true);
    return () => { window.removeEventListener("resize", fit); window.removeEventListener("scroll", fit, true); };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) { setOpen(false); setRevoking(false); } };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", close); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [open]);
  async function autonomy(level: "off" | "supervised") {
    setOpen(false); setNote(undefined);
    try { await actions.onAutonomy!(agent.id, level); setNote({ text: level === "off" ? `${agent.name} acts only when asked.` : `${agent.name} is set to Supervised. Tasks it starts on its own come in a later version.`, error: false }); }
    catch { setNote({ text: "Could not change autonomy. Try again.", error: true }); }
  }
  async function rotate() {
    setOpen(false); setNote(undefined);
    if (!window.confirm(`Issue a new token for ${agent.name}? The current token stops working at once.`)) return;
    try {
      const token = await actions.external!.rotate(agent.id);
      const endpoint = await actions.external!.endpoint().catch(() => null);
      setShownToken({ token, endpoint });
    } catch (e) { setNote({ text: externalErrorText(e), error: true }); }
  }
  async function revoke() {
    setOpen(false); setNote(undefined); setRevoking(false);
    try { await actions.external!.revoke(agent.id); setNote({ text: `${agent.name}'s token was revoked. Issue a new token to let it connect again.`, error: false }); }
    catch (e) { setNote({ text: externalErrorText(e), error: true }); }
  }
  async function restart() {
    setOpen(false); setRestarting(true); setNote(undefined);
    try { await actions.onRestart(agent.id); setNote({ text: `${agent.name} was restarted.`, error: false }); }
    catch (e) { setNote({ text: agentActionErrorText(e, "restart"), error: true }); }
    finally { setRestarting(false); }
  }
  return (
    <div className="agent-menu" ref={box}>
      {showRestart && !external ? (
        <button type="button" className="hdr-btn" data-testid="header-restart" title="Restart this agent's process: running work stops, memory and files stay" onClick={() => void restart()} disabled={restarting}>
          {restarting ? "Restarting…" : "Restart"}
        </button>
      ) : null}
      <button type="button" className="hdr-btn agent-menu-button" data-testid="agent-menu" aria-haspopup="menu" aria-expanded={open}
        ref={button} aria-label={`Manage ${agent.name}`} title={`Manage ${agent.name}`} onClick={() => setOpen((o) => !o)} disabled={restarting}>
        {compact ? "⋯" : <><span className="manage-word">Manage</span><span className="manage-dots" aria-hidden="true">⋯</span></>}
      </button>
      {open ? (
        <div className="agent-menu-list" role="menu" aria-label={`Manage ${agent.name}`} ref={list} data-placed={place ? "true" : "false"}
          style={place ?? { visibility: "hidden", position: "fixed", left: 0, top: 0, right: "auto", maxWidth: 420 }}>
          {actions.onProfile ? <button type="button" role="menuitem" data-testid="menu-profile" onClick={() => { setOpen(false); actions.onProfile!(); }}>Profile</button> : null}
          {actions.onReminders ? <button type="button" role="menuitem" data-testid="menu-reminders" onClick={() => { setOpen(false); actions.onReminders!(agent.id); }}>Reminders and promises</button> : null}
          {actions.onAutonomy && !external ? (
            <div className="agent-menu-group" role="group" aria-label="Autonomy">
              <span className="agent-menu-label">Autonomy</span>
              {(["off", "supervised"] as const).map((l) => (
                <button key={l} type="button" role="menuitemradio" aria-checked={(agent.autonomy ?? "off") === l} data-testid={`autonomy-${l}`}
                  onClick={() => void autonomy(l)}>{(agent.autonomy ?? "off") === l ? "✓ " : ""}{l === "off" ? "Off: acts only when asked" : "Supervised: acts on its own, asks before risky steps"}</button>
              ))}
              <button type="button" role="menuitemradio" aria-checked={false} disabled data-testid="autonomy-autonomous">Autonomous (later)</button>
            </div>
          ) : null}
          {actions.onResources && actions.loadResources && agent.size && !external && agent.kind !== "host" ? (
            <button type="button" role="menuitem" data-testid="menu-resources" onClick={() => { setOpen(false); setNote(undefined); setResources(true); }}>
              Resources and model ({agent.size.cpus} CPU, {Math.round((agent.size.memoryMb / 1024) * 100) / 100} GB, {agent.size.model})…
            </button>
          ) : null}
          {actions.limits ? (
            <button type="button" role="menuitem" data-testid="menu-limits" onClick={() => { setOpen(false); setNote(undefined); setLimits(true); }}>Pause and daily limits…</button>
          ) : null}
          {external && actions.external ? (
            <>
              <button type="button" role="menuitem" data-testid="external-deny-edit" onClick={() => { setOpen(false); setNote(undefined); setDenyOpen(true); }}>Agents it can't see…</button>
              <button type="button" role="menuitem" data-testid="external-token-rotate" onClick={() => void rotate()}>New token…</button>
              {revoking
                ? <button type="button" role="menuitem" className="danger-text" data-testid="external-token-revoke-confirm" onClick={() => void revoke()}>Click again to revoke the token</button>
                : <button type="button" role="menuitem" className="danger-text" data-testid="external-token-revoke" onClick={() => setRevoking(true)}>Revoke token</button>}
            </>
          ) : null}
          {actions.onSharedRooms ? (
            <button type="button" role="menuitemcheckbox" aria-checked={agent.noSharedRooms === true} data-testid="menu-no-shared-rooms"
              onClick={() => { setOpen(false); setNote(undefined); void shared.toggle(); }}>{agent.noSharedRooms ? "✓ " : ""}{NO_SHARED_TEXT.menu}</button>
          ) : null}
          {!external ? <button type="button" role="menuitem" data-testid="menu-restart" onClick={() => void restart()}>Restart</button> : null}
          {agent.role !== "hr" ? <button type="button" role="menuitem" className="danger-text" data-testid="menu-layoff" onClick={() => { setOpen(false); setLayoff(true); }}>Lay off…</button> : null}
        </div>
      ) : null}
      {note ? <span className={note.error ? "agent-menu-note error" : "agent-menu-note"} role="status" data-testid="agent-menu-note">{note.text}</span> : null}
      {resources && actions.onResources && actions.loadResources && agent.size ? (
        <ResourcesDialog name={agent.name} current={agent.size} load={() => actions.loadResources!(agent.providerId)} switching={agent.providerSwitch} browser={agent.browser === true} onClose={() => setResources(false)}
          onSave={async (c) => {
            const r = await actions.onResources!(agent.id, c);
            if ("diskGb" in c) { setNote({ text: `${agent.name}'s disk is now ${c.diskGb} GB.`, error: false }); return; }
            const s = { ...agent.size!, ...c };
            const moved = c.providerId !== undefined ? ` It moves to ${s.model} once its current reply is done, then restarts; memory and work carry over.` : "";
            const size = `${s.cpus} CPU, ${s.memoryMb / 1024} GB`;
            setNote({ text: `${agent.name} now has ${moved ? size : `${size} and ${s.model}`}.${moved}${r.warning ? ` ${r.warning}` : ""}`, error: false });
          }} />
      ) : null}
      {limits && actions.limits ? (
        <LimitsDialog name={agent.name} load={() => actions.limits!.load(agent.id)} onSave={(l) => actions.limits!.save(agent.id, l)} onPause={(on) => actions.limits!.pause(agent.id, on)} onClose={() => setLimits(false)} />
      ) : null}
      {denyOpen && external && actions.external ? (
        <DenyDialog name={agent.name} agents={actions.external.others(agent.id)} load={denyLoad} save={(ids) => actions.external!.saveDeny(agent.id, ids)} onClose={() => setDenyOpen(false)} />
      ) : null}
      {shownToken ? <TokenPanel name={agent.name} token={shownToken.token} endpoint={shownToken.endpoint} onClose={() => setShownToken(undefined)} /> : null}
      {shared.dialog}
      {layoff ? <LayoffDialog agent={agent} onLayoff={actions.onLayoff} onClose={() => setLayoff(false)} onDone={(a) => { setLayoff(false); onLaidOff(a); }} /> : null}
    </div>
  );
}
