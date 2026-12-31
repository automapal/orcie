import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useFocusAfter } from "./focusAfter";
import { notShareableText } from "./NoSharedRooms";
import { AgentPicker } from "./AgentPicker";
import { ApiError } from "./api";
import { purposeLength, purposeProblem, ROOM_PURPOSE_MAX } from "./roomPurpose";
export { roomPurpose } from "./roomPurpose";
import { cleanNote, noteLength, noteProblem, ROOM_NOTE_MAX } from "./roomNote";
export { roomNote } from "./roomNote";
import { ROOM_TITLE_MAX, type AgentStatus } from "./contract";
import { forbiddenText } from "./notEncrypted";
import { t, useT } from "./i18n";
import { Icon } from "./Icons";
import { useReturnFocus } from "./modalFocus";
import { ConnectorConsent } from "./ConnectedAgents";

export interface RoomAgent { readonly id: string; readonly name: string; readonly status: AgentStatus | string; readonly role?: string | undefined }
export type ReplyMode = "parallel" | "sequential";
/** Spec 01.4: rooms are always parallel. The sequential mode (U2) stays built but hidden until the owner decides; a room that is
 * already sequential still shows the choice, so the owner can move it back to parallel. */
export const SEQUENTIAL_ROOMS = false;

export function roomErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 501) return t("room.err.notYet");
    if (e.status === 404) return t("room.err.gone");
    if (e.status === 400) return t("room.err.refused");
    if (e.status === 403) return forbiddenText(e);
  }
  return t("common.tryAgain");
}

/** D93 Trust (#87): the room menu's words. "Trusted by you: …" is the owner-approved line shown under the room title.
 * D140: read in the current language each time (getters); the English is the same as before. */
export const TRUST_TEXT = {
  get line() { return t("room.trust.line"); },
  get trust() { return t("room.trust.trust"); },
  get untrust() { return t("room.trust.untrust"); },
  get ask() { return t("room.trust.ask"); },
  get confirm() { return t("room.trust.confirm"); },
};

/** A small popover that closes on outside click or Escape. */
export function usePopover() {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useReturnFocus({ active: open });
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    // Picker a11y [automapal-orcie-fe]: an Escape something inside already used (a dialog, a picker) is left alone.
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); setOpen(false); } };
    document.addEventListener("mousedown", close); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", esc); };
  }, [open]);
  return { open, setOpen, box };
}

/**
 * Owner controls in a room header (U2), adapted under D38 from the earlier Orcie room header: "Agents (N)" opens a checklist
 * of all agents (tick adds, untick removes, at once), and the room menu renames, sets how replies work, and archives.
 */
export function RoomControls({ title, purpose, note, memberIds, agents, replyMode = "parallel", archived = false, onAdd, onRemove, onUpdate, sharing, trusted = false, onTrust, hiddenNote, connectorService, pinned, onPin, externalAsks, openRequest, policy }: {
  /** D119: why some agents aren't listed (set to "Don't add to shared rooms" while the room is shared). */
  hiddenNote?: string | undefined;
  /** C4: the Share control, shown next to Add (owner only). */
  sharing?: ReactNode;
  /** D91 point 4, the owner's view only: the room's note (standing instructions the agents here follow). */
  note?: string | undefined;
  title: string; purpose?: string | undefined; memberIds: readonly string[]; agents: readonly RoomAgent[]; replyMode?: ReplyMode; archived?: boolean;
  /** #229 slice 2: the service a connected agent sends to; adding one asks first, and `consent` says the owner allowed it. */
  connectorService?: ((agentId: string) => string | undefined) | undefined;
  onAdd: (agentId: string, opts?: { consent?: true }) => Promise<void>; onRemove: (agentId: string) => Promise<void>;
  onUpdate: (change: { title?: string; purpose?: string; note?: string; replyMode?: ReplyMode; archived?: boolean }) => Promise<void>;
  /** D93 Trust (#87, owner only): whether this room is trusted, and turning it on or off. */
  trusted?: boolean;
  onTrust?: ((on: boolean) => Promise<void>) | undefined;
  /** #1639 [automapal-orcie-frontend]: whether this room is in the person's Pinned list, and pinning or unpinning it. */
  pinned?: boolean;
  onPin?: ((on: boolean) => Promise<void>) | undefined;
  /** byo-agents §9.6 [automapal-orcie-frontend]: other Orcies' bring-your-own agents waiting to join, at the top of the members panel. */
  externalAsks?: ReactNode;
  /** A changed number opens the members panel (the room.external_ask notice's action). */
  openRequest?: number | undefined;
  /** byo-agents §9.5 [automapal-orcie-fe-3]: the Policy section of Room settings (owner or co-owner only), shown while not archived. */
  policy?: ReactNode;
}) {
  const tr = useT();
  const people = usePopover();
  const menu = usePopover();
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [name, setName] = useState(title);
  // Turning trust on asks first: it lets members' lines here reach the owner's agents elsewhere unchecked.
  const [askTrust, setAskTrust] = useState(false);
  useEffect(() => { if (!menu.open) setAskTrust(false); }, [menu.open]);
  // Shown at once while a change is on its way; dropped when it lands or fails.
  const [intent, setIntent] = useState<Readonly<Record<string, boolean>>>({});
  // #229 slice 2: the connected agent waiting on the owner's consent before it is added (nothing is sent until Allow).
  const [asking, setAsking] = useState<{ id: string; service: string } | undefined>(undefined);
  useEffect(() => { if (!people.open) setAsking(undefined); }, [people.open]);
  const { setOpen: openPeople } = people;
  useEffect(() => { if (openRequest) openPeople(true); }, [openRequest, openPeople]);
  useEffect(() => setName(title), [title]);
  const [aim, setAim] = useState(purpose ?? "");
  useEffect(() => setAim(purpose ?? ""), [purpose]);
  const aimProblem = purposeProblem(aim);
  const aimChanged = aim.trim() !== (purpose ?? "");
  const [memo, setMemo] = useState(note ?? "");
  const focusAfter = useFocusAfter();
  useEffect(() => setMemo(note ?? ""), [note]);
  const memoProblem = noteProblem(memo);
  const memoChanged = cleanNote(memo) !== (note ?? "");
  // #276 [automapal-orcie-fe-3]: what a screen reader hears about the note without leaving the box: a problem as it
  // appears while typing, and that a save went through (the hint's running count is left out, so it isn't read per key).
  const [noteSaved, setNoteSaved] = useState<"saved" | "cleared" | undefined>(undefined);
  // RoomControls a11y [automapal-orcie-fe-3]: ids are per instance, and a busy menu button stays focusable (aria-disabled, not
  // `disabled`, so focus doesn't fall to the page) while busyRef ignores a second click or Enter until the change settles.
  const uid = useId();
  const ids = { name: `${uid}-name`, purpose: `${uid}-purpose`, purposeHint: `${uid}-purpose-hint`, noteHint: `${uid}-note-hint`, trustAsk: `${uid}-trust-ask` };
  const busyRef = useRef(false);
  const isBusy = busy !== undefined;
  // #448 [automapal-orcie-fe-4]: a change that lands is said in a status line that is always in the page (a closed list keeps
  // it), and a refusal is the description of the control it came from (`failed` is that control's key).
  const [said, setSaid] = useState("");
  const [failed, setFailed] = useState<string | undefined>(undefined);
  const errorIds = { agents: `${uid}-agents-error`, menu: `${uid}-menu-error` };
  const describe = (key: string, where: "agents" | "menu", ...also: (string | undefined)[]) =>
    [...also, error !== undefined && failed === key ? errorIds[where] : undefined].filter(Boolean).join(" ") || undefined;
  const agentName = (id: string) => agents.find((a) => a.id === id)?.name ?? "";

  async function run(key: string, f: () => Promise<void>, done?: () => string) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(key); setError(undefined); setFailed(undefined); setSaid("");
    try { await f(); if (done) setSaid(done()); }
    catch (e) { setError(notShareableText(e, agents.find((a) => a.id === key)?.name) ?? roomErrorText(e)); setFailed(key); }
    finally { busyRef.current = false; setBusy(undefined); }
  }
  function rename(e: FormEvent) {
    e.preventDefault();
    const t = name.trim();
    if (busyRef.current || !t || t === title || t.length > ROOM_TITLE_MAX) return;
    // Rename turns itself off once the new name lands, so focus goes back to the box.
    void run("rename", () => onUpdate({ title: t }), () => tr("room.done.renamed", { title: t })).finally(() => focusAfter({ testid: "room-rename" }));
  }

  function savePurpose(e: FormEvent) {
    e.preventDefault();
    if (busyRef.current || aimProblem || !aimChanged) return;
    const next = aim.trim();
    void run("purpose", () => onUpdate({ purpose: next }), () => tr(next === "" ? "room.done.purposeCleared" : "room.done.purposeSaved")).finally(() => focusAfter({ testid: "room-purpose" }));
  }
  function saveNote(e: FormEvent) {
    e.preventDefault();
    if (busyRef.current || memoProblem || !memoChanged) return;
    // Save disables itself while busy and after it, so once the save settles focus goes back to the box.
    const next = cleanNote(memo);
    setNoteSaved(undefined);
    void run("note", async () => { await onUpdate({ note: next }); setNoteSaved(next === "" ? "cleared" : "saved"); }).finally(() => focusAfter({ testid: "room-note" }));
  }

  return (
    <div className="room-controls">
      {!archived && (SEQUENTIAL_ROOMS || replyMode === "sequential") ? (
        <div className="seg" role="radiogroup" aria-label={tr("room.replyHow")} title={tr("room.replyHowTitle")}>
          {(["parallel", "sequential"] as const).map((m) => (
            <button key={m} type="button" role="radio" aria-checked={replyMode === m} data-testid={`reply-seg-${m}`} aria-disabled={isBusy || undefined} aria-describedby={describe("mode", "menu")}
              title={tr(m === "parallel" ? "room.parallelTitle" : "room.sequentialTitle")}
              onClick={() => { if (!busyRef.current && m !== replyMode) void run("mode", () => onUpdate({ replyMode: m })); }}>{tr(m === "parallel" ? "room.parallel" : "room.sequential")}</button>
          ))}
        </div>
      ) : null}
      <div className="hdr-pop" ref={people.box}>
        <button type="button" className="hdr-btn" data-testid="room-agents" aria-label={tr("room.agents.buttonFor", { title })} title={tr("room.agents.title")} aria-expanded={people.open} onClick={() => { setError(undefined); people.setOpen((o) => !o); }}>
          <span aria-hidden="true" className="hdr-plus">+</span><span aria-hidden="true" className="hdr-word"> {tr("room.agents.add")}<span className="wide-only">{tr("room.agents.addWide")}</span></span>
        </button>
        {people.open ? (
          <div className="pop" role="dialog" aria-label={tr("room.agents.dialogFor", { title })} data-testid="room-agents-menu">
            {externalAsks}
            <p className="pop-hint">{tr("room.agents.hint")}</p>
            {agents.length === 0 ? <p className="pop-hint">{tr("room.agents.none")}</p> : null}
            {hiddenNote ? <p className="pop-hint" data-testid="room-agents-hidden">{hiddenNote}</p> : null}
            <AgentPicker agents={agents} checked={(id) => intent[id] ?? memberIds.includes(id)} disabled={busy !== undefined} testId="room-agent-toggle" idPrefix="room-agents" describedBy={(id) => describe(id, "agents")}
              onToggle={(id) => {
                const on = memberIds.includes(id);
                const service = on ? undefined : connectorService?.(id);
                if (service) { setError(undefined); setAsking({ id, service }); return; }
                setIntent((m) => ({ ...m, [id]: !on }));
                void run(id, () => (on ? onRemove(id) : onAdd(id)), () => tr(on ? "room.done.removed" : "room.done.added", { name: agentName(id) })).finally(() => setIntent((m) => { const n = { ...m }; delete n[id]; return n; }));
              }} />
            {error ? <p className="error" role="alert" id={errorIds.agents} data-testid="room-controls-error">{error}</p> : null}
          </div>
        ) : null}
        {/* Inside the popover's box, so a click in the dialog doesn't close the list behind it. */}
        {people.open && asking ? <ConnectorConsent agentName={agents.find((a) => a.id === asking.id)?.name ?? ""} service={asking.service} where={{ kind: "room", name: title }}
          onCancel={() => setAsking(undefined)}
          onConfirm={async () => { setSaid(""); await onAdd(asking.id, { consent: true }); setSaid(tr("room.done.added", { name: agentName(asking.id) })); setAsking(undefined); }} /> : null}
      </div>
      {!archived && sharing ? sharing : null}
      <div className="hdr-pop" ref={menu.box}>
        <button type="button" className="hdr-btn" data-testid="room-menu" aria-label={tr("room.menu.buttonFor", { title })} title={tr("room.menu.title")} aria-expanded={menu.open} onClick={() => { setError(undefined); menu.setOpen((o) => !o); }}><Icon name="more" /></button>
        {menu.open ? (
          <div className="pop" role="dialog" aria-label={tr("room.menu.buttonFor", { title })} data-testid="room-menu-panel">
            <form className="pop-form" onSubmit={rename}>
              {/* The label holds only its word: wrapped round the row, the box's name took the button's word too ("Name Rename"). */}
              <div className="pop-label">
                <label htmlFor={ids.name}>{tr("room.menu.name")}</label>
                <span className="pop-inline">
                  <input id={ids.name} data-testid="room-rename" aria-describedby={describe("rename", "menu")} value={name} maxLength={ROOM_TITLE_MAX + 20} onChange={(e) => setName(e.target.value)} />
                  <button type="submit" data-testid="room-rename-save" aria-disabled={isBusy || undefined} aria-describedby={describe("rename", "menu")}
                    disabled={!name.trim() || name.trim() === title || name.trim().length > ROOM_TITLE_MAX}>{tr("room.menu.rename")}</button>
                </span>
              </div>
            </form>
            {!archived ? (
              <form className="pop-form" onSubmit={savePurpose}>
                <div className="pop-label">
                  <label htmlFor={ids.purpose}>{tr("room.menu.purpose")}</label>
                  <span className="pop-inline">
                    <input id={ids.purpose} data-testid="room-purpose" value={aim} maxLength={ROOM_PURPOSE_MAX * 2 + 20} placeholder={tr("room.menu.purposePlaceholder")} autoComplete="off"
                      aria-invalid={aimProblem ? true : undefined} aria-describedby={describe("purpose", "menu", ids.purposeHint)} onChange={(e) => setAim(e.target.value)} />
                    <button type="submit" data-testid="room-purpose-save" aria-disabled={isBusy || undefined} aria-describedby={describe("purpose", "menu")} disabled={!!aimProblem || !aimChanged}
                      aria-label={tr(aim.trim() === "" && purpose ? "room.menu.clearPurpose" : "room.menu.savePurpose")}>{tr(aim.trim() === "" && purpose ? "room.menu.clear" : "room.menu.save")}</button>
                  </span>
                </div>
                <p className="pop-hint" id={ids.purposeHint} data-testid="room-purpose-hint">{aimProblem
                  ? <span className="error">{aimProblem}</span>
                  : tr("room.menu.purposeHint", { count: purposeLength(aim), max: ROOM_PURPOSE_MAX })}</p>
              </form>
            ) : null}
            {!archived ? (
              <form className="pop-form" onSubmit={saveNote} data-testid="room-note-form">
                <label className="pop-label">{tr("room.menu.note")}
                  <textarea className="pop-note" data-testid="room-note" value={memo} rows={4} maxLength={ROOM_NOTE_MAX * 2 + 20}
                    placeholder={tr("room.menu.notePlaceholder")} aria-invalid={memoProblem ? true : undefined} aria-describedby={describe("note", "menu", ids.noteHint)}
                    onChange={(e) => { setMemo(e.target.value); setNoteSaved(undefined); }} />
                </label>
                <span className="pop-inline pop-note-actions">
                  <button type="submit" data-testid="room-note-save" aria-disabled={isBusy || undefined} aria-describedby={describe("note", "menu")} disabled={!!memoProblem || !memoChanged}
                    aria-label={tr(cleanNote(memo) === "" && note ? "room.menu.clearNote" : "room.menu.saveNote")}>{tr(cleanNote(memo) === "" && note ? "room.menu.clear" : "room.menu.save")}</button>
                </span>
                <p className="pop-hint" id={ids.noteHint} data-testid="room-note-hint">{memoProblem
                  ? <span className="error">{memoProblem}</span>
                  : tr("room.menu.noteHint", { count: noteLength(memo), max: ROOM_NOTE_MAX })}</p>
                <p className="sr-only" role="status" data-testid="room-note-status">{memoProblem
                  ?? (noteSaved ? tr(noteSaved === "cleared" ? "room.menu.noteCleared" : "room.menu.noteSaved") : "")}</p>
              </form>
            ) : null}
            {SEQUENTIAL_ROOMS || replyMode === "sequential" ? <fieldset className="pop-label">
              <legend>{tr("room.menu.replies")}</legend>
              {(["parallel", "sequential"] as const).map((m) => (
                <label key={m} className="pop-row">
                  <input type="radio" name="reply-mode" data-testid={`reply-${m}`} checked={replyMode === m} aria-disabled={isBusy || undefined} aria-describedby={describe("mode", "menu")}
                    onChange={() => { if (!busyRef.current && m !== replyMode) void run("mode", () => onUpdate({ replyMode: m })); }} />
                  <span>{tr(m === "parallel" ? "room.menu.parallel" : "room.menu.sequential")}</span>
                </label>
              ))}
            </fieldset> : null}
            {!archived && policy ? policy : null}
            {onTrust && !archived ? (trusted ? (
              <button type="button" className="pop-action" data-testid="room-untrust" aria-disabled={isBusy || undefined} aria-describedby={describe("trust", "menu")}
                onClick={() => void run("trust", () => onTrust(false), () => tr("room.done.untrusted")).finally(() => focusAfter({ testid: "room-trust" }))}>{TRUST_TEXT.untrust}</button>
            ) : askTrust ? (
              <div className="pop-label" data-testid="room-trust-ask">
                <p className="pop-hint" id={ids.trustAsk}>{TRUST_TEXT.ask}</p>
                <span className="pop-inline">
                  <button type="button" className="primary" data-testid="room-trust-confirm" aria-disabled={isBusy || undefined} aria-describedby={describe("trust", "menu", ids.trustAsk)}
                    onClick={() => void run("trust", async () => { await onTrust(true); setAskTrust(false); }, () => tr("room.done.trusted")).finally(() => focusAfter({ testid: "room-untrust" }))}>{TRUST_TEXT.confirm}</button>
                  <button type="button" data-testid="room-trust-cancel" aria-disabled={isBusy || undefined}
                    onClick={() => { if (busyRef.current) return; setAskTrust(false); focusAfter({ testid: "room-trust" }); }}>{tr("common.cancel")}</button>
                </span>
              </div>
            ) : (
              <button type="button" className="pop-action" data-testid="room-trust" aria-disabled={isBusy || undefined}
                onClick={() => { if (busyRef.current) return; setAskTrust(true); focusAfter({ testid: "room-trust-confirm" }); }}>{TRUST_TEXT.trust}</button>
            )) : null}
            {onPin ? (
              <button type="button" className="pop-action" data-testid="room-pin" data-pinned={pinned ? "true" : "false"} aria-disabled={isBusy || undefined} aria-describedby={describe("pin", "menu")}
                onClick={() => void run("pin", () => onPin(!pinned), () => tr(pinned ? "side.pins.unpinned" : "side.pins.pinned", { title }))}>
                {tr(pinned ? "side.pins.unpin" : "side.pins.pin")}
              </button>
            ) : null}
            <button type="button" className={archived ? "pop-action" : "pop-action danger"} data-testid="room-archive" aria-disabled={isBusy || undefined} aria-describedby={describe("archive", "menu")}
              onClick={() => void run("archive", () => onUpdate({ archived: !archived }), () => tr(archived ? "room.done.unarchived" : "room.done.archived"))}>
              {tr(archived ? "room.menu.unarchive" : "room.menu.archive")}
            </button>
            {!archived ? <p className="pop-hint">{tr("room.menu.archiveHint")}</p> : null}
            {error ? <p className="error" role="alert" id={errorIds.menu} data-testid="room-controls-error">{error}</p> : null}
          </div>
        ) : null}
      </div>
      <p className="sr-only" role="status" data-testid="room-controls-status">{said}</p>
    </div>
  );
}
