// #1672 slice 5 web part 2 (d1672 §9) [automapal-orcie-fe-2]: "Who can do what here" on an agent's or a room's page. People
// down the side (the owner first), this kind's verbs across; each cell says allow, deny or can't, and where it comes from.
// An owner adds or removes a person's permission here (POST/DELETE /api/policies, two-step); anyone else who may see the
// table (agent.configure, room.manage) reads it only. Opened on demand, and read again when a policy changes.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ApiError, SignedOutError, type Api } from "./api";
import { accessGrid, accessResource, missingNeed, tableVerbs, type AccessKind, type AccessLine } from "./access";
import { GRANT_NEEDS, type Permission, type PersonView, type PolicyEffect, type Principal } from "./contract";
import { GroupPicker, groupOf, groupPrincipal, groupSources, useGroupText, type GroupPick, type GroupSource } from "./GroupPicker";
import { tryAgainText } from "./notEncrypted";
import { t, useT, type TKey } from "./i18n";

export const permLabel = (p: Permission): string => t(`perm.${p}` as TKey);

/** The refusal text for a policy write; shared with Person → Access. */
export function policyErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "2fa_setup_required" || e.code === "not_enrolled" || e.code === "2fa_required") return t("access.who.needs2fa");
    if (e.code === "outside_ceiling") return t("access.who.ceiling");
    if (e.code === "fixed_role") return t("access.who.fixedRole");
    if (e.status === 409 || e.code === "exists") return t("access.who.exists");
  }
  return tryAgainText(e);
}

type Status = { ok: boolean; text: string } | undefined;

export function AccessTable({ api, kind, id, isOwner, policyVersion = 0, onSignedOut }: {
  api: Api; kind: AccessKind; id: string; isOwner: boolean; policyVersion?: number; onSignedOut: () => void;
}) {
  const tr = useT();
  const idBase = useId();
  const resource = accessResource(kind, id);
  const verbs = tableVerbs(kind);
  const [open, setOpen] = useState(false);
  const [lines, setLines] = useState<readonly AccessLine[] | undefined>(undefined);
  const [people, setPeople] = useState<readonly PersonView[]>([]);
  const [status, setStatus] = useState<Status>(undefined);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [pick, setPick] = useState<{ who: "person" | "group"; person: string; group: GroupPick; perm: Permission; effect: PolicyEffect }>({ who: "person", person: "", group: { source: "", group: "" }, perm: verbs[0]!, effect: "allow" });
  const [sources, setSources] = useState<readonly GroupSource[]>([]);
  const [groupInvalid, setGroupInvalid] = useState(false);
  const groupRef = useRef<HTMLInputElement | null>(null);
  const groupText = useGroupText(sources);
  const [reload, setReload] = useState(0);

  const fail = useCallback((e: unknown) => {
    if (e instanceof SignedOutError) { onSignedOut(); return; }
    setStatus({ ok: false, text: policyErrorText(e) });
  }, [onSignedOut]);

  // Another resource is another table: close it and forget what was read.
  useEffect(() => { setOpen(false); setLines(undefined); setStatus(undefined); }, [kind, id]);

  useEffect(() => {
    if (!open || !resource) return;
    let live = true;
    // #1672 criterion 5: an owner may also give a permission to a sign-in group, from a source that reports groups
    const signin = isOwner ? Promise.resolve().then(() => api.signinSettings()).catch((e: unknown) => { if (e instanceof SignedOutError) throw e; return undefined; }) : Promise.resolve(undefined);
    Promise.resolve().then(() => Promise.all([api.access(resource), isOwner ? api.people() : Promise.resolve([] as readonly PersonView[]), signin]))
      .then(([rows, ppl, si]) => { if (!live) return; const grid = accessGrid(rows, verbs); setPeople(ppl); setSources(groupSources(si?.sources)); setLines(grid); })
      .catch((e: unknown) => { if (live) fail(e); });
    return () => { live = false; };
    // verbs follows kind; policyVersion and reload read the table again.
  }, [api, resource, open, isOwner, policyVersion, reload, fail]); // eslint-disable-line react-hooks/exhaustive-deps

  const candidates = people.filter((p) => p.state === "approved" && (p.role === "member" || p.role === "viewer"));
  const personOf = (principal: string) => (principal.startsWith("person:") ? people.find((p) => p.id === principal.slice(7)) : undefined);

  // Who the add form gives to: a person while there is one to pick, else a group when a source reports groups.
  const who = sources.length === 0 ? "person" : candidates.length === 0 ? "group" : pick.who;

  async function add() {
    if (busyRef.current || !resource) return;
    let principal: Principal | undefined;
    if (who === "group") {
      principal = groupPrincipal({ source: pick.group.source || sources[0]?.id || "", group: pick.group.group });
      setGroupInvalid(!principal);
      if (!principal) { groupRef.current?.focus(); return; }
    } else {
      const person = pick.person || candidates[0]?.id;
      principal = person ? `person:${person}` : undefined;
    }
    if (!principal) return;
    busyRef.current = true; setBusy(true); setStatus(undefined);
    try {
      await api.addPolicy({ principal, effect: pick.effect, perm: pick.perm, resource });
      if (who === "group") setPick((p) => ({ ...p, group: { ...p.group, group: "" } }));
      // The server leaves out an allow that has no effect yet (talk without view), so say why the row does not show.
      const need = pick.effect === "allow" ? GRANT_NEEDS[pick.perm] : undefined;
      const line = lines?.find((l) => l.principal === principal);
      setStatus({ ok: true, text: need && line?.cells[need]?.effect !== "allow" ? tr("access.who.addedNeeds", { perm: permLabel(need) }) : tr("access.who.added") });
      setReload((n) => n + 1);
    } catch (e) { fail(e); }
    finally { busyRef.current = false; setBusy(false); }
  }

  async function remove(policyId: string) {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setStatus(undefined);
    try {
      await api.deletePolicy(policyId);
      setStatus({ ok: true, text: tr("access.who.removed") });
      setReload((n) => n + 1);
    } catch (e) { fail(e); }
    finally { busyRef.current = false; setBusy(false); }
  }

  if (!resource) return null;
  const sourceText = (line: AccessLine, perm: Permission): string => {
    const c = line.cells[perm];
    if (!c) return "";
    // a group's own row: what was set for that group (never "from role")
    if (groupOf(line.principal) && (c.via === "group" || c.via === "role")) return tr("access.who.via.group");
    // a person who has it through a sign-in group they are in
    if (c.via === "group") return tr("access.who.via.groupMember");
    if (c.via === "role") {
      const role = personOf(line.principal)?.role;
      return role ? tr("access.who.fromRole", { role: tr(`people.roles.role.${role}` as TKey) }) : tr("access.who.fromRoleAny");
    }
    return tr(`access.who.via.${c.via}` as TKey);
  };

  return (
    <section className="access-who" data-testid="access-who" aria-labelledby={`${idBase}-t`}>
      <h3 id={`${idBase}-t`} className="access-who-head">
        <button type="button" className="access-who-toggle" data-testid="access-who-toggle" aria-expanded={open} aria-controls={`${idBase}-body`}
          onClick={() => setOpen((o) => !o)}>{tr("access.who.title")}</button>
      </h3>
      <div role="status" data-testid="access-status">{open && status?.ok ? <p className="admin-ok">{status.text}</p> : null}</div>
      {open ? (
        <div id={`${idBase}-body`} className="access-who-body">
          <p className="admin-sub">{tr("access.who.lead")}{isOwner ? null : ` ${tr("access.who.readOnly")}`}</p>
          {status && !status.ok ? <p className="error" role="alert" data-testid="access-error">{status.text}</p> : null}
          {!lines ? (status && !status.ok ? null : <p role="status">{tr("access.who.loading")}</p>) : (
            <>
              {lines.length <= 1 ? <p className="admin-sub" data-testid="access-empty">{tr("access.who.empty")}</p> : null}
              <div className="access-who-scroll" tabIndex={0} role="region" aria-labelledby={`${idBase}-t`}>
                <table className="access-who-table">
                  <thead>
                    <tr><th scope="col">{tr("access.who.who")}</th>{verbs.map((v) => <th scope="col" key={v}>{permLabel(v)}</th>)}</tr>
                  </thead>
                  <tbody>
                    {lines.map((line) => {
                      const person = personOf(line.principal);
                      const group = groupOf(line.principal);
                      const name = group ? groupText(group) : line.name;
                      return (
                        <tr key={line.principal} data-testid={`access-row-${line.principal}`} data-kind={group ? "group" : undefined}>
                          <th scope="row">{line.principal === "role:owner" ? tr("access.who.via.owner") : group ? (
                            <><span className="access-row-kind" data-testid="access-row-group-label">{tr("access.group.label")}</span> {name}</>
                          ) : line.name}</th>
                          {verbs.map((v) => {
                            const c = line.cells[v];
                            const need = missingNeed(line.cells, v);
                            const readOnlyPost = v === "room.post" && c?.effect === "allow" && person?.canSend === false;
                            return (
                              <td key={v} data-testid={`access-cell-${line.principal}-${v}`} data-effect={c?.effect ?? "none"} className={`access-cell access-cell-${c?.effect ?? "none"}`}>
                                <span className="access-cell-effect">{c ? tr(c.effect === "allow" ? "access.who.allow" : "access.who.deny") : tr("access.who.none")}</span>
                                {c ? <span className="access-cell-via">{sourceText(line, v)}</span> : null}
                                {readOnlyPost ? <span className="access-cell-note">{tr("access.who.canSendOff")}</span> : null}
                                {need ? <span className="access-cell-note">{tr("access.who.needs", { perm: permLabel(need) })}</span> : null}
                                {isOwner && (c?.via === "person" || (c?.via === "group" && group)) && c.policyId ? (
                                  <button type="button" className="access-remove" data-testid="access-remove" aria-disabled={busy}
                                    aria-label={tr("access.who.removeLabel", { perm: permLabel(v), name })}
                                    onClick={() => { if (c.policyId) void remove(c.policyId); }}>{tr("access.who.remove")}</button>
                                ) : null}
                              </td>
                            );
                          })}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {isOwner ? (candidates.length === 0 && sources.length === 0 ? <p className="admin-sub">{tr("access.who.noPeople")}</p> : (
                // Not a <form>: on an agent this sits inside the profile form, and a nested submit would save and close the profile.
                <div className="access-add-form" role="group" aria-label={tr("access.who.add")}
                  onKeyDown={(e) => { if (e.key === "Enter" && e.target instanceof HTMLInputElement) { e.preventDefault(); void add(); } }}>
                  {sources.length > 0 && candidates.length > 0 ? (
                    <label>{tr("access.who.addWho")}
                      <select data-testid="access-add-who" value={who} onChange={(e) => { const w = e.currentTarget.value === "group" ? "group" : "person"; setPick((p) => ({ ...p, who: w })); setGroupInvalid(false); }}>
                        <option value="person">{tr("access.who.addKind.person")}</option>
                        <option value="group">{tr("access.who.addKind.group")}</option>
                      </select>
                    </label>
                  ) : null}
                  {who === "group" ? (
                    <GroupPicker ref={groupRef} idBase={`${idBase}-add`} testid="access-add" sources={sources} value={pick.group} invalid={groupInvalid}
                      onChange={(g) => { setPick((p) => ({ ...p, group: g })); if (groupInvalid) setGroupInvalid(false); }} />
                  ) : (
                    <label>{tr("access.who.addPerson")}
                      <select data-testid="access-add-person" value={pick.person || candidates[0]!.id} onChange={(e) => { const person = e.currentTarget.value; setPick((p) => ({ ...p, person })); }}>
                        {candidates.map((p) => <option key={p.id} value={p.id}>{p.displayName || p.email}</option>)}
                      </select>
                    </label>
                  )}
                  <label>{tr("access.who.addPerm")}
                    <select data-testid="access-add-perm" value={pick.perm} onChange={(e) => { const perm = e.currentTarget.value as Permission; if (verbs.includes(perm)) setPick((p) => ({ ...p, perm })); }}>
                      {verbs.map((v) => <option key={v} value={v}>{permLabel(v)}</option>)}
                    </select>
                  </label>
                  <label>{tr("access.who.addEffect")}
                    <select data-testid="access-add-effect" value={pick.effect} onChange={(e) => { const effect = e.currentTarget.value === "deny" ? "deny" : "allow"; setPick((p) => ({ ...p, effect })); }}>
                      <option value="allow">{tr("access.who.allow")}</option>
                      <option value="deny">{tr("access.who.deny")}</option>
                    </select>
                  </label>
                  <button type="button" className="field-row-button" data-testid="access-add" aria-disabled={busy} onClick={() => void add()}>{tr("access.who.add")}</button>
                </div>
              )) : null}
            </>
          )}
        </div>
      ) : null}
    </section>
  );
}
