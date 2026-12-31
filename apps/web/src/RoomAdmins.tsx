// #1659 slice 5 web part 2 (d1659 §6, §11) [automapal-orcie-fe-3]: Room settings → Admins and members. The room's admins
// (creator first, with a badge), making a person an admin or not, the people in the room (owner only: /api/people is the only
// place person ids come from), and the add-agent picker. An agent the server refuses with 403 `agent_not_shared` stays listed
// but greyed (aria-disabled, described by roomAdmins.agentNotShared and who it isn't shared with), so the reason stays readable.
import { useEffect, useId, useRef, useState } from "react";
import { ApiError, type Api } from "./api";
import { SHARING_ERRORS, type PersonView, type RoomAdmins as RoomAdminsView } from "./contract";
import { roomErrorText, usePopover, type RoomAgent } from "./RoomControls";
import { Icon } from "./Icons";
import { useT, t } from "./i18n";

/** What a refusal from this panel says. `names` are the server's list (agents or readers) when it sent one. */
export function roomAdminsErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.status === 400 && e.code === SHARING_ERRORS.viewerCannotAdmin) return t("roomAdmins.err.viewer");
    if (e.status === 409 && e.code === SHARING_ERRORS.creator) return t("roomAdmins.err.creator");
    if (e.status === 403 && e.code === SHARING_ERRORS.agentNotShared) {
      const names = e.extra?.agents ?? e.extra?.members ?? [];
      return t("roomAdmins.err.personNotShared", { names: names.join(", ") });
    }
    if (e.status === 403 && e.code === "forbidden_perm") return t("roomAdmins.err.forbidden");
  }
  return roomErrorText(e);
}

export function RoomAdminsPanel({ api, roomId, title, isOwner, agents, memberIds, onChanged, policyVersion = 0 }: {
  api: Api; roomId: string; title: string;
  /** The owner also gets the people pickers (person ids come from the owner-only /api/people). */
  isOwner: boolean;
  /** Agents the caller may add here (the owner's agents, or a member's managed ones). */
  agents: readonly RoomAgent[];
  /** The agents in the room now. */
  memberIds: readonly string[];
  /** After a change lands, so the room's lists refresh. */
  onChanged?: (() => void) | undefined;
  /** Bumped on policy.changed: an open panel re-reads canManage, so a revoked room.manage drops the controls (#1672). */
  policyVersion?: number | undefined;
}) {
  const tr = useT();
  const pop = usePopover();
  const uid = useId();
  const ids = {
    admins: `${uid}-admins`, people: `${uid}-people`, agents: `${uid}-agents`, adminPick: `${uid}-admin-pick`,
    personPick: `${uid}-person-pick`, error: `${uid}-error`, ro: `${uid}-ro`,
  };
  const [view, setView] = useState<RoomAdminsView | undefined>(undefined);
  const [people, setPeople] = useState<readonly PersonView[] | undefined>(undefined);
  const [adminPick, setAdminPick] = useState("");
  const [personPick, setPersonPick] = useState("");
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const busyRef = useRef(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [failed, setFailed] = useState<string | undefined>(undefined);
  const [said, setSaid] = useState("");
  // Agents the server refused (§6), with the readers each isn't shared with. Kept while the panel is mounted.
  const [notShared, setNotShared] = useState<Readonly<Record<string, readonly string[]>>>({});

  async function load() {
    try {
      const [v, p] = await Promise.all([api.roomAdmins(roomId), isOwner ? api.people() : Promise.resolve(undefined)]);
      setView(v); setPeople(p);
    } catch (e) { setError(roomAdminsErrorText(e)); setFailed("load"); }
  }
  useEffect(() => {
    if (!pop.open) return;
    setView(undefined); setError(undefined); setFailed(undefined);
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reload on open or a new room only
  }, [pop.open, roomId]);
  // #1672 [automapal-orcie-fe-2]: a policy change re-reads the open panel in place (no flash back to loading).
  const seenPolicy = useRef(policyVersion);
  useEffect(() => {
    if (seenPolicy.current === policyVersion) return;
    seenPolicy.current = policyVersion;
    if (pop.open) void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-read on a policy change only
  }, [policyVersion]);

  async function run(key: string, f: () => Promise<void>, done: () => string, onRefused?: (e: unknown) => boolean) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(key); setError(undefined); setFailed(undefined); setSaid("");
    try { await f(); setSaid(done()); onChanged?.(); await load(); }
    catch (e) { if (!onRefused?.(e)) { setError(roomAdminsErrorText(e)); setFailed(key); } }
    finally { busyRef.current = false; setBusy(undefined); }
  }
  const describe = (key: string, ...also: (string | undefined)[]) =>
    [...also, error !== undefined && failed === key ? ids.error : undefined].filter(Boolean).join(" ") || undefined;

  const canManage = view?.canManage === true;
  const adminIds = new Set(view?.admins.map((a) => a.personId) ?? []);
  const approved = (people ?? []).filter((p) => p.state === "approved" && p.role !== "owner");
  const inRoom = approved.filter((p) => p.grants?.rooms.includes(roomId));
  const outOfRoom = approved.filter((p) => !p.grants?.rooms.includes(roomId));
  // A viewer can't be an admin (§11): only members who read the room are offered.
  const adminCandidates = inRoom.filter((p) => p.role === "member" && !adminIds.has(p.id));
  const addable = agents.filter((a) => !memberIds.includes(a.id));
  const nameOf = (id: string) => (people ?? []).find((p) => p.id === id)?.displayName ?? view?.admins.find((a) => a.personId === id)?.name ?? "";
  const isBusy = busy !== undefined;
  // #630 [automapal-orcie-fe-3]: every owner is an admin of every room (d1659 §1), so an owner's row (an owner who made the room)
  // has no Remove: removing it would only clear the creator mark. The signed-in owner counts even before /api/people answers.
  const ownerIds = new Set([...(people ?? []).filter((p) => p.role === "owner").map((p) => p.id), ...(isOwner && api.personId ? [api.personId] : [])]);

  return (
    <div className="hdr-pop room-admins" ref={pop.box}>
      <button type="button" className="hdr-btn" data-testid="room-admins" aria-label={tr("roomAdmins.openFor", { title })} title={tr("roomAdmins.open")}
        aria-expanded={pop.open} onClick={() => pop.setOpen((o) => !o)}>
        <span aria-hidden="true" className="hdr-icon"><Icon name="people" /></span><span aria-hidden="true" className="hdr-word">{tr("roomAdmins.open")}</span>
      </button>
      {pop.open ? (
        <div className="pop" role="dialog" aria-label={tr("roomAdmins.openFor", { title })} data-testid="room-admins-panel">
          {view === undefined && failed !== "load" ? <p className="pop-hint" role="status">{tr("roomAdmins.loading")}</p> : null}
          {view ? (
            <>
              <h3 className="pop-hint" id={ids.admins}>{tr("roomAdmins.title")}</h3>
              {view.admins.length === 0 ? <p className="pop-hint">{tr("roomAdmins.none")}</p> : (
                <ul className="pop-list" aria-labelledby={ids.admins} data-testid="room-admins-list">
                  {view.admins.map((a) => (
                    <li key={a.personId} data-testid="room-admin">
                      <span className="pop-list-name">{a.name}</span>
                      {a.creator ? <span className="badge" data-testid="room-admin-creator">{tr("roomAdmins.creator")}</span> : null}
                      {canManage && (!a.creator || isOwner) && !ownerIds.has(a.personId) ? (
                        <button type="button" data-testid="room-admin-remove" aria-label={tr("roomAdmins.removeFor", { name: a.name })}
                          aria-disabled={isBusy || undefined} aria-describedby={describe(`admin-${a.personId}`)}
                          onClick={() => void run(`admin-${a.personId}`, () => api.removeRoomAdmin(roomId, a.personId), () => tr("roomAdmins.done.removed", { name: a.name }))}>
                          {tr("roomAdmins.remove")}
                        </button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
              {!canManage ? <p className="pop-hint" id={ids.ro} data-testid="room-admins-readonly">{tr("roomAdmins.readOnly")}</p> : null}
              {canManage && isOwner && adminCandidates.length > 0 ? (
                <form className="pop-form" onSubmit={(e) => {
                  e.preventDefault();
                  const id = adminPick;
                  if (!id) return;
                  void run("admin-add", () => api.setRoomAdmin(roomId, id), () => { setAdminPick(""); return tr("roomAdmins.done.added", { name: nameOf(id) }); });
                }}>
                  <div className="pop-label">
                  <label htmlFor={ids.adminPick}>{tr("roomAdmins.addLabel")}</label>
                  <span className="pop-inline">
                    <select id={ids.adminPick} data-testid="room-admin-pick" value={adminPick} onChange={(e) => setAdminPick(e.target.value)} aria-describedby={describe("admin-add")}>
                      <option value="">{tr("roomAdmins.pick")}</option>
                      {adminCandidates.map((p) => <option key={p.id} value={p.id}>{p.displayName}</option>)}
                    </select>
                    <button type="submit" data-testid="room-admin-add" aria-disabled={isBusy || !adminPick || undefined} aria-describedby={describe("admin-add")}>{tr("roomAdmins.add")}</button>
                  </span>
                  </div>
                </form>
              ) : null}
              {canManage && isOwner && people ? (
                <>
                  <h3 className="pop-hint" id={ids.people}>{tr("roomAdmins.people")}</h3>
                  <ul className="pop-list" aria-labelledby={ids.people} data-testid="room-people-list">
                    {inRoom.map((p) => (
                      <li key={p.id} data-testid="room-person">
                        <span className="pop-list-name">{p.displayName}</span>
                        <button type="button" data-testid="room-person-remove" aria-label={tr("roomAdmins.removePersonFor", { name: p.displayName })}
                          aria-disabled={isBusy || undefined} aria-describedby={describe(`person-${p.id}`)}
                          onClick={() => void run(`person-${p.id}`, () => api.removeRoomMember(roomId, p.id), () => tr("roomAdmins.done.personRemoved", { name: p.displayName }))}>
                          {tr("roomAdmins.remove")}
                        </button>
                      </li>
                    ))}
                  </ul>
                  {outOfRoom.length > 0 ? (
                    <form className="pop-form" onSubmit={(e) => {
                      e.preventDefault();
                      const id = personPick;
                      if (!id) return;
                      void run("person-add", () => api.addRoomPerson(roomId, id), () => { setPersonPick(""); return tr("roomAdmins.done.personAdded", { name: nameOf(id) }); });
                    }}>
                      <div className="pop-label">
                      <label htmlFor={ids.personPick}>{tr("roomAdmins.addPersonLabel")}</label>
                      <span className="pop-inline">
                        <select id={ids.personPick} data-testid="room-person-pick" value={personPick} onChange={(e) => setPersonPick(e.target.value)} aria-describedby={describe("person-add")}>
                          <option value="">{tr("roomAdmins.pick")}</option>
                          {outOfRoom.map((p) => <option key={p.id} value={p.id}>{p.displayName}</option>)}
                        </select>
                        <button type="submit" data-testid="room-person-add" aria-disabled={isBusy || !personPick || undefined} aria-describedby={describe("person-add")}>{tr("roomAdmins.addPerson")}</button>
                      </span>
                      </div>
                    </form>
                  ) : null}
                </>
              ) : null}
              {canManage ? (
                <>
                  <h3 className="pop-hint" id={ids.agents}>{tr("roomAdmins.agents")}</h3>
                  {addable.length === 0 ? <p className="pop-hint">{tr("roomAdmins.noAgents")}</p> : (
                    <ul className="pop-list" aria-labelledby={ids.agents} data-testid="room-agent-list">
                      {addable.map((a) => {
                        const missing = notShared[a.id];
                        const why = `${uid}-why-${a.id}`;
                        return (
                          <li key={a.id} data-testid="room-agent-candidate" data-not-shared={missing ? "true" : undefined}>
                            <span className="pop-list-name">{a.name}</span>
                            <button type="button" data-testid="room-agent-add" aria-label={tr("roomAdmins.addAgentFor", { name: a.name })}
                              aria-disabled={isBusy || missing !== undefined || undefined}
                              aria-describedby={describe(`agent-${a.id}`, missing ? why : undefined, missing && missing.length > 0 ? `${why}-who` : undefined)}
                              onClick={() => {
                                if (missing) return;
                                void run(`agent-${a.id}`, () => api.addRoomMember(roomId, a.id), () => tr("room.done.added", { name: a.name }), (e) => {
                                  if (!(e instanceof ApiError) || e.status !== 403 || e.code !== SHARING_ERRORS.agentNotShared) return false;
                                  setNotShared((m) => ({ ...m, [a.id]: e.extra?.members ?? [] }));
                                  return true;
                                });
                              }}>
                              {tr("roomAdmins.addAgent")}
                            </button>
                            {missing ? (
                              <span className="pop-hint" data-testid="room-agent-not-shared">
                                {/* Two ids in aria-describedby, so a screen reader hears a space between the sentences. */}
                                <span id={why}>{tr("roomAdmins.agentNotShared")}</span>
                                {missing.length > 0 ? <>{" "}<span id={`${why}-who`} data-testid="room-agent-missing">{tr("roomAdmins.missing", { names: missing.join(", ") })}</span></> : null}
                              </span>
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </>
              ) : null}
            </>
          ) : null}
          {error ? <p className="error" role="alert" id={ids.error} data-testid="room-admins-error">{error}</p> : null}
        </div>
      ) : null}
      <p className="sr-only" role="status" data-testid="room-admins-status">{said}</p>
    </div>
  );
}
