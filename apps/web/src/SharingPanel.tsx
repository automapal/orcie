// #1659 slice 5 [automapal-orcie-fe-2] (docs/design/d1659-agent-sharing.md §3, §8.1, §11): the agent page's Sharing panel.
// A scope picker (Only me, Named people, Named rooms, Everyone in the workspace; people and rooms can both be on), a row per
// person or room with see / talk / execute, and the read-only "Other Orcies" rows (C3 shares, edited in Pairing). The panel
// keeps a draft; Save sends the whole set in one PUT and reads it back. The cells follow §3: talk needs see, execute needs
// talk. A new row starts at see + talk; execute is off until ticked, asks for two-step on save (403 2fa_setup_required) and
// is shown for external agents only (§13.3). canEdit false (a room admin who isn't a sharer) shows everything disabled.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ApiError, SignedOutError, type Api } from "./api";
import { useT, type TKey } from "./i18n";
import { isLanPower, lanPowerText } from "./notEncrypted";
import type { AgentSharing, AgentSharingUpdate, Grants, SharingRow } from "./contract";

type Cell = keyof Grants;
interface Draft {
  readonly peopleOn: boolean; readonly roomsOn: boolean;
  readonly people: readonly SharingRow[]; readonly rooms: readonly SharingRow[];
  readonly workspace: Grants | null;
}
export interface SharingCandidate { readonly id: string; readonly name: string }

const NEW_ROW: Grants = { see: true, talk: true, execute: false };

/** One cell changed, the others moved to keep §3: on pulls the cells it needs on, off pushes the cells needing it off. */
export function setCell(g: Grants, cell: Cell, on: boolean): Grants {
  if (cell === "see") return on ? { ...g, see: true } : { see: false, talk: false, execute: false };
  if (cell === "talk") return on ? { ...g, see: true, talk: true } : { ...g, talk: false, execute: false };
  return on ? { see: true, talk: true, execute: true } : { ...g, execute: false };
}

const draftOf = (s: AgentSharing): Draft => ({ peopleOn: s.people.length > 0, roomsOn: s.rooms.length > 0, people: s.people, rooms: s.rooms, workspace: s.workspace });
const cells = ({ see, talk, execute }: Grants): Grants => ({ see, talk, execute });

/** The PUT body for a draft: a scope that is off sends no rows. */
export function updateOf(d: Draft): AgentSharingUpdate {
  return {
    people: d.peopleOn ? d.people.map((r) => ({ id: r.id, ...cells(r) })) : [],
    rooms: d.roomsOn ? d.rooms.map((r) => ({ id: r.id, ...cells(r) })) : [],
    workspace: d.workspace ? cells(d.workspace) : null,
  };
}

const LAN_POWER = "lan_owner_power" as const;

export function SharingPanel({ api, agentId, name, external, people, rooms, onSignedOut, onSetUpTwoFactor }: {
  api: Api; agentId: string; name: string;
  /** Execute is for external agents only in v1 (§13.3): a built-in agent shows see and talk. */
  external: boolean;
  /** Who the add-person and add-room pickers offer (the server still checks: 404 for an unknown person or an unread room). */
  people: readonly SharingCandidate[]; rooms: readonly SharingCandidate[];
  onSignedOut?: (() => void) | undefined; onSetUpTwoFactor?: (() => void) | undefined;
}) {
  const tr = useT();
  const titleId = `${useId()}-title`;
  const [saved, setSaved] = useState<AgentSharing | undefined>();
  const [draft, setDraft] = useState<Draft | undefined>();
  const [unserved, setUnserved] = useState(false);
  const [busy, setBusy] = useState(false);
  // #671 Q101 [automapal-orcie-fe-3]: LAN_POWER marks the home-network listener's owner-power refusal, said as why + where.
  const [error, setError] = useState<TKey | typeof LAN_POWER | undefined>();
  const errText = (k: TKey | typeof LAN_POWER) => k === LAN_POWER ? lanPowerText({ status: 403, code: "lan_owner_power" }) : tr(k);
  const [needs2fa, setNeeds2fa] = useState(false);
  const [done, setDone] = useState(false);
  const signedOut = useRef(onSignedOut); signedOut.current = onSignedOut;

  /** 401 signs out; 404, 405 and 501 on the read mean this server has no sharing routes yet (the panel stays away). */
  const fail = useCallback((e: unknown, reading: boolean): void => {
    if (e instanceof SignedOutError || (e instanceof ApiError && e.status === 401)) { signedOut.current?.(); return; }
    if (reading && e instanceof ApiError && (e.status === 404 || e.status === 405 || e.status === 501)) { setUnserved(true); return; }
    if (e instanceof ApiError && (e.code === "2fa_setup_required" || e.code === "not_enrolled")) { setNeeds2fa(true); return; }
    if (isLanPower(e)) { setError(LAN_POWER); return; }
    if (e instanceof ApiError && e.status === 404) { setError("sharing.err.gone"); return; }
    if (e instanceof ApiError && e.status === 403) { setError("sharing.notSharer"); return; }
    setError(reading ? "sharing.err.load" : "sharing.err.save");
  }, []);

  const load = useCallback(async () => {
    try { const s = await api.agentSharing(agentId); setSaved(s); setDraft(draftOf(s)); setError(undefined); } catch (e) { fail(e, true); }
  }, [api, agentId, fail]);
  useEffect(() => { void load(); }, [load]);

  if (unserved) return null;
  const head = <h2 className="form-section" id={titleId} data-testid="sharing-title">{tr("sharing.title")}</h2>;
  if (!saved || !draft) {
    return <section className="profile-sharing" data-testid="sharing" aria-labelledby={titleId}>{head}
      {error ? <p className="error" role="alert" data-testid="sharing-error">{errText(error)}</p> : <p className="hint" data-testid="sharing-loading">{tr("common.loading")}</p>}
    </section>;
  }

  const ro = !saved.canEdit || busy;
  const edit = (d: Partial<Draft>) => { setDraft({ ...draft, ...d }); setDone(false); setError(undefined); setNeeds2fa(false); };
  const onlyMe = !draft.peopleOn && !draft.roomsOn && !draft.workspace;
  const body = updateOf(draft);
  const changed = JSON.stringify(body) !== JSON.stringify(updateOf(draftOf(saved)));
  const hadExecute = (list: readonly SharingRow[], id: string) => list.some((r) => r.id === id && r.execute);
  const cellLabel = (cell: Cell, who: string) => tr(`sharing.${cell}For` as TKey, { name: who });

  const save = async () => {
    if (ro || !changed) return;
    setBusy(true); setError(undefined); setNeeds2fa(false);
    try { await api.putAgentSharing(agentId, body); const s = await api.agentSharing(agentId); setSaved(s); setDraft(draftOf(s)); setDone(true); }
    catch (e) { fail(e, false); }
    finally { setBusy(false); }
  };

  const grantCells = (g: Grants, who: string, testid: string, onChange: (g: Grants) => void, isNewExecute: boolean) => (
    <span className="sharing-cells">
      {(["see", "talk", ...(external ? ["execute"] as const : [])] as const).map((cell) => (
        <label key={cell} className="sharing-cell">
          <input type="checkbox" data-testid={`${testid}-${cell}`} checked={g[cell]} disabled={ro} aria-label={cellLabel(cell, who)}
            onChange={(e) => onChange(setCell(g, cell, e.target.checked))} />
          {tr(`sharing.${cell}` as TKey)}
        </label>
      ))}
      {external && g.execute && isNewExecute ? <span className="hint" role="note" data-testid={`${testid}-execute-warn`}>{tr("sharing.executeWarn", { agent: name })}</span> : null}
    </span>
  );

  const rowList = (kind: "people" | "rooms", list: readonly SharingRow[], candidates: readonly SharingCandidate[]) => {
    const setList = (next: readonly SharingRow[]) => edit(kind === "people" ? { people: next } : { rooms: next });
    const left = candidates.filter((c) => !list.some((r) => r.id === c.id));
    const pick = `sharing-add-${kind === "people" ? "person" : "room"}`;
    return (
      <div className="sharing-rows" data-testid={`sharing-${kind}-rows`}>
        {list.length === 0 ? <p className="hint" data-testid={`sharing-${kind}-empty`}>{tr(`sharing.${kind}Empty` as TKey)}</p> : (
          <ul>
            {list.map((r) => (
              <li key={r.id} data-testid={`sharing-${kind === "people" ? "person" : "room"}-row`} data-id={r.id}>
                <span className="sharing-name">{r.name}</span>
                {grantCells(r, r.name, `sharing-${kind === "people" ? "person" : "room"}-${r.id}`, (g) => setList(list.map((x) => (x.id === r.id ? { ...x, ...g } : x))), !hadExecute(kind === "people" ? saved.people : saved.rooms, r.id))}
                <button type="button" className="link" data-testid={`sharing-remove-${r.id}`} disabled={ro} aria-label={tr("sharing.removeFor", { name: r.name })}
                  onClick={() => setList(list.filter((x) => x.id !== r.id))}>{tr("sharing.remove")}</button>
              </li>
            ))}
          </ul>
        )}
        {saved.canEdit && left.length > 0 ? (
          <select data-testid={pick} disabled={ro} value="" aria-label={tr(kind === "people" ? "sharing.addPerson" : "sharing.addRoom")}
            onChange={(e) => { const c = left.find((x) => x.id === e.target.value); if (c) setList([...list, { id: c.id, name: c.name, ...NEW_ROW }]); }}>
            <option value="">{tr(kind === "people" ? "sharing.addPerson" : "sharing.addRoom")}</option>
            {left.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        ) : null}
      </div>
    );
  };

  return (
    <section className="profile-sharing" data-testid="sharing" aria-labelledby={titleId}>
      {head}
      {!saved.canEdit ? <p className="hint" role="note" data-testid="sharing-not-sharer">{tr("sharing.notSharer")}</p> : null}
      <fieldset className="sharing-scopes" disabled={ro}>
        <legend className="sr-only">{tr("sharing.title")}</legend>
        <label><input type="checkbox" data-testid="sharing-only-me" checked={onlyMe}
          onChange={(e) => { if (e.target.checked) edit({ peopleOn: false, roomsOn: false, people: [], rooms: [], workspace: null }); }} />{tr("sharing.onlyMe")}</label>
        <label><input type="checkbox" data-testid="sharing-scope-people" checked={draft.peopleOn}
          onChange={(e) => edit(e.target.checked ? { peopleOn: true } : { peopleOn: false, people: [] })} />{tr("sharing.people")}</label>
        {draft.peopleOn ? rowList("people", draft.people, people) : null}
        <label><input type="checkbox" data-testid="sharing-scope-rooms" checked={draft.roomsOn}
          onChange={(e) => edit(e.target.checked ? { roomsOn: true } : { roomsOn: false, rooms: [] })} />{tr("sharing.rooms")}</label>
        {draft.roomsOn ? rowList("rooms", draft.rooms, rooms) : null}
        <label><input type="checkbox" data-testid="sharing-scope-workspace" checked={draft.workspace !== null}
          onChange={(e) => edit({ workspace: e.target.checked ? NEW_ROW : null })} />{tr("sharing.workspace")}</label>
        {draft.workspace ? <div className="sharing-rows" data-testid="sharing-workspace-row">
          {grantCells(draft.workspace, tr("sharing.workspace"), "sharing-workspace", (g) => edit({ workspace: g }), saved.workspace?.execute !== true)}
        </div> : null}
      </fieldset>
      {saved.peers.length > 0 ? (
        <div className="sharing-peers" data-testid="sharing-peers">
          <h3>{tr("sharing.otherOrcies")}</h3>
          <ul>
            {saved.peers.map((p) => (
              <li key={p.peerId} data-testid="sharing-peer-row" data-id={p.peerId}>
                <span className="sharing-name">{p.name}</span>
                <span className="sharing-cells">
                <label className="sharing-cell"><input type="checkbox" data-testid={`sharing-peer-${p.peerId}-talk`} checked disabled aria-label={cellLabel("talk", p.name)} />{tr("sharing.talk")}</label>
                {external ? <label className="sharing-cell" title={tr("sharing.peerNoExecute")}><input type="checkbox" data-testid={`sharing-peer-${p.peerId}-execute`} checked={false} disabled aria-label={cellLabel("execute", p.name)} />{tr("sharing.execute")}</label> : null}
                </span>
              </li>
            ))}
          </ul>
          <p className="hint" role="note" data-testid="sharing-peer-no-execute">{tr("sharing.peerNoExecute")}</p>
        </div>
      ) : null}
      {needs2fa ? <p className="hint" role="note" data-testid="sharing-needs2fa">{tr("sharing.needs2fa")}
        {onSetUpTwoFactor ? <> <button type="button" data-testid="sharing-setup-2fa" onClick={onSetUpTwoFactor}>{tr("settings.export.setUp2fa")}</button></> : null}</p> : null}
      {error ? <p className="error" role="alert" data-testid="sharing-error">{errText(error)}</p> : null}
      {done ? <p className="hint" role="status" data-testid="sharing-saved">{tr("sharing.saved")}</p> : null}
      {saved.canEdit ? <button type="button" data-testid="sharing-save" aria-disabled={!changed || busy} onClick={() => void save()}>{busy ? tr("sharing.saving") : tr("sharing.save")}</button> : null}
    </section>
  );
}
