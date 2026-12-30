// #1672 slice 5 web part 2 (d1672 §9) [automapal-orcie-fe-2]: Person → Access. What one person may do beyond their role
// (their own policies, removable), then what their role gives (greyed, "from role"). An owner adds a verb on everywhere,
// a scope, or one agent or room, as allow or deny. Owner only (GET/POST/DELETE /api/policies need the two-step).
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { SignedOutError, type Api } from "./api";
import { personAccessRows, writableVerbs, type PersonAccessRow } from "./access";
import { resourceFits, type Permission, type PersonView, type PolicyEffect, type Resource } from "./contract";
import { permLabel, policyErrorText } from "./AccessTable";
import { useT, type TKey } from "./i18n";

type Opt = { id: string; name: string };
const SCOPES = ["room:granted", "agent:granted", "agent:managed", "agent:in-room"] as const;
const SCOPE_KEY: Record<(typeof SCOPES)[number], TKey> = {
  "room:granted": "access.who.res.roomGranted", "agent:granted": "access.who.res.agentGranted",
  "agent:managed": "access.who.res.agentManaged", "agent:in-room": "access.who.res.agentInRoom",
};

export function PersonAccess({ api, person, agents, rooms, policyVersion = 0, onSignedOut }: {
  api: Api; person: PersonView; agents: readonly Opt[]; rooms: readonly Opt[]; policyVersion?: number; onSignedOut: () => void;
}) {
  const tr = useT();
  const idBase = useId();
  const verbs = writableVerbs("any");
  const [rows, setRows] = useState<readonly PersonAccessRow[] | undefined>(undefined);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [reload, setReload] = useState(0);
  const [perm, setPerm] = useState<Permission>(verbs[0]!);
  const [resource, setResource] = useState("*");
  const [effect, setEffect] = useState<PolicyEffect>("allow");
  const roleName = tr(`people.roles.role.${person.role === "viewer" ? "viewer" : "member"}` as TKey);

  const fail = useCallback((e: unknown) => {
    if (e instanceof SignedOutError) { onSignedOut(); return; }
    setStatus({ ok: false, text: policyErrorText(e) });
  }, [onSignedOut]);

  useEffect(() => {
    let live = true;
    Promise.resolve().then(() => api.policies())
      .then(({ policies }) => { if (live) setRows(personAccessRows(policies.filter((p) => p.principal === `person:${person.id}`), policies.filter((p) => p.principal === `role:${person.role}`), roleName)); })
      .catch((e: unknown) => { if (live) fail(e); });
    return () => { live = false; };
  }, [api, person.id, person.role, roleName, policyVersion, reload, fail]);

  const resourceName = (r: string): string => {
    if (r === "*") return tr("access.who.res.all");
    if ((SCOPES as readonly string[]).includes(r)) return tr(SCOPE_KEY[r as (typeof SCOPES)[number]]);
    const [kind, id] = r.split(":") as [string, string];
    if (kind === "agent") return tr("access.who.res.agent", { name: agents.find((a) => a.id === id)?.name ?? id });
    return tr("access.who.res.room", { name: rooms.find((x) => x.id === id)?.name ?? id });
  };

  // The places this verb may go: everywhere, the scopes that fit it, then each agent or room of its kind.
  const places: readonly string[] = ["*", ...SCOPES.filter((s) => resourceFits(perm, s)),
    ...agents.map((a) => `agent:${a.id}`).filter((r) => resourceFits(perm, r)),
    ...rooms.map((x) => `room:${x.id}`).filter((r) => resourceFits(perm, r))];
  const place = places.includes(resource) ? resource : "*";

  async function run(job: () => Promise<unknown>, done: TKey) {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setStatus(undefined);
    try {
      await job();
      setStatus({ ok: true, text: tr(done) });
      setReload((n) => n + 1);
    } catch (e) { fail(e); }
    finally { busyRef.current = false; setBusy(false); }
  }

  return (
    <div className="person-access" data-testid="person-access" role="group" aria-labelledby={`${idBase}-t`}>
      <p className="admin-sub" id={`${idBase}-t`}>{tr("access.person.lead", { name: person.displayName })}</p>
      <div role="status" data-testid="person-access-status">{status?.ok ? <p className="admin-ok">{status.text}</p> : null}</div>
      {status && !status.ok ? <p className="error" role="alert" data-testid="person-access-error">{status.text}</p> : null}
      {!rows ? (status && !status.ok ? null : <p role="status">{tr("common.loading")}</p>) : (
        <>
          {rows.length === 0 ? <p className="admin-sub" data-testid="person-access-empty">{tr("access.person.empty")}</p> : (
            <ul className="person-access-list">
              {rows.map((r, i) => {
                const p = r.policy;
                const line = `${permLabel(p.perm)} · ${resourceName(p.resource)}`;
                const pid = !r.fromRole && "id" in p ? p.id : undefined;
                return (
                  <li key={`${r.fromRole ? "r" : "p"}${i}`} className={`person-access-row${r.fromRole ? " person-access-role" : ""}`}
                    data-testid="person-access-row" data-effect={p.effect} data-from-role={r.fromRole ? "true" : undefined}>
                    <span className="person-access-what">
                      <span className={`access-cell-effect access-cell-${p.effect}`}>{tr(p.effect === "allow" ? "access.who.allow" : "access.who.deny")}</span> {line}
                      {r.fromRole ? <span className="access-cell-via">{tr("access.who.fromRole", { role: r.fromRole })}</span> : null}
                    </span>
                    {pid ? (
                      <button type="button" className="access-remove" data-testid="person-access-remove" aria-disabled={busy}
                        aria-label={tr("access.who.removeLabel", { perm: line, name: person.displayName })}
                        onClick={() => void run(() => api.deletePolicy(pid), "access.who.removed")}>{tr("access.who.remove")}</button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
          <form className="access-add-form" onSubmit={(e) => {
            e.preventDefault();
            void run(() => api.addPolicy({ principal: `person:${person.id}`, effect, perm, resource: place as Resource }), "access.who.added");
          }}>
            <label>{tr("access.who.addPerm")}
              <select data-testid="person-access-perm" value={perm} onChange={(e) => { const v = e.currentTarget.value as Permission; if (verbs.includes(v)) setPerm(v); }}>
                {verbs.map((v) => <option key={v} value={v}>{permLabel(v)}</option>)}
              </select>
            </label>
            <label>{tr("access.who.addResource")}
              <select data-testid="person-access-resource" value={place} onChange={(e) => setResource(e.currentTarget.value)}>
                {places.map((r) => <option key={r} value={r}>{resourceName(r)}</option>)}
              </select>
            </label>
            <label>{tr("access.who.addEffect")}
              <select data-testid="person-access-effect" value={effect} onChange={(e) => setEffect(e.currentTarget.value === "deny" ? "deny" : "allow")}>
                <option value="allow">{tr("access.who.allow")}</option>
                <option value="deny">{tr("access.who.deny")}</option>
              </select>
            </label>
            <button type="submit" data-testid="person-access-add" aria-disabled={busy}>{tr("access.who.add")}</button>
          </form>
        </>
      )}
    </div>
  );
}
