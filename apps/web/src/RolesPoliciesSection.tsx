// #1672 slice 5 [automapal-orcie-fe-3] (d1672 §9, §12 item 5): Settings → People → Roles & policies. One tab per role
// (member, viewer, then each custom role) and a "New role" button. A tab lists the role's built-in rows, locked, each with a
// "Turn off" that stores a `*` deny for that verb, then the stored rows, each with Remove, then an add form. A verb only owners
// may hold is offered but cannot be added, and says why. Every read and write needs the owner's second step: without it set up
// the section says so and offers to set it up; when it needs passing again the app's two-step prompt asks.
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { ApiError, CUSTOM_ROLE_LABEL_MAX, SignedOutError, type Api } from "./api";
import { EDITABLE_ROLES, IMPLICIT_ONLY_VERBS, OWNER_ONLY_VERBS, PERMISSION_VERBS, PERMISSIONS, RESOURCE_SCOPES, isCustomRoleName, resourceFits, type CustomRole, type EditableRole, type Permission, type Policy, type PolicyEffect, type Principal, type Resource } from "./contract";
import { GroupPicker, groupOf, groupPrincipal, groupSources, type GroupPick, type GroupSource } from "./GroupPicker";
import { InlineConfirm } from "./InlineConfirm";
import { tryAgainText } from "./notEncrypted";
import { t, useT, type TKey } from "./i18n";

type Data = { policies: readonly Policy[]; custom: readonly CustomRole[] | undefined; sources: readonly GroupSource[] };

/** #1672 criterion 5: the "Sign-in groups" tab's key; never a role name (a role name has no `@`). */
const GROUPS_TAB = "@groups";
type Status = { ok: boolean; text: string } | undefined;

/** Verbs a policy may name; `agent.share` comes only with managing an agent (§4), so it is never offered. */
export const POLICY_VERBS: readonly Permission[] = PERMISSION_VERBS.filter((v) => !IMPLICIT_ONLY_VERBS.includes(v));
const SETUP_2FA = new Set(["2fa_setup_required", "not_enrolled", "needs_2fa"]);

const permLabel = (p: Permission) => t(`perm.${p}` as TKey);

/** The base a role's built-in rows come from: a built-in role is its own, a custom role has its base's (d1672 §3). */
function baseOf(role: string, custom: readonly CustomRole[] | undefined): EditableRole | undefined {
  if ((EDITABLE_ROLES as readonly string[]).includes(role)) return role as EditableRole;
  return custom?.find((c) => c.name === role)?.base;
}

/** A role's "turned off" mark for a built-in verb: a stored deny on `*` for that verb (§9). */
const isOffMark = (p: Policy, role: string) => !p.builtin && p.principal === `role:${role}` && p.effect === "deny" && p.resource === "*";

/** A built-in role's name is taken, so typing one says so rather than showing the format rule. */
const BUILTIN_NAMES: readonly string[] = ["owner", "member", "viewer"];

export function RolesPoliciesSection({ api, onSignedOut, twoFactor, onSetUpTwoFactor, rooms, agents }: {
  api: Api;
  onSignedOut: () => void;
  /** #1775 follow-up: false, this owner has no second step set up, so the section says so without asking the server (which
   *  only refuses, and the refused call is a console error on People). undefined: not known; the server's refusal decides. */
  twoFactor?: boolean | undefined;
  onSetUpTwoFactor?: (() => void) | undefined;
  rooms?: readonly { id: string; title: string }[] | undefined;
  agents?: readonly { id: string; name: string }[] | undefined;
}) {
  const tr = useT();
  const ids = useId();
  const [data, setData] = useState<Data | undefined>(undefined);
  const [state, setState] = useState<"loading" | "ready" | "needs2fa" | "failed">(twoFactor === false ? "needs2fa" : "loading");
  const [loadError, setLoadError] = useState("");
  const [tab, setTab] = useState<string>("member");
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [status, setStatus] = useState<Status>(undefined);
  const [newOpen, setNewOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | undefined>(undefined);
  const busyRef = useRef(false);
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const newButtonRef = useRef<HTMLButtonElement | null>(null);

  /** Turns a failure into what the section shows; true when it was handled without an error line. */
  const fail = useCallback((e: unknown): string | undefined => {
    if (e instanceof SignedOutError) { onSignedOut(); return undefined; }
    if (e instanceof ApiError && SETUP_2FA.has(e.code ?? "")) { setState("needs2fa"); return undefined; }
    // the app's two-step prompt asks, then the owner tries again
    if (e instanceof ApiError && e.code === "2fa_required") return undefined;
    return tryAgainText(e);
  }, [onSignedOut]);

  const load = useCallback(async () => {
    const [p, r, s] = await Promise.all([
      api.policies(),
      // before custom roles (d1672 slice 4) the server has no list, or no route: the section shows the two built-in roles only
      api.customRoles().catch((e: unknown) => { if (e instanceof ApiError && (e.status === 404 || e.status === 405)) return { custom: undefined }; throw e; }),
      // the sources a group can come from; without them the groups tab still lists stored group rows, and says how to add a source
      Promise.resolve().then(() => api.signinSettings()).catch((e: unknown) => { if (e instanceof SignedOutError) throw e; return undefined; }),
    ]);
    return { policies: p.policies, custom: r.custom, sources: groupSources(s?.sources) } satisfies Data;
  }, [api]);

  useEffect(() => {
    if (twoFactor === false) { setState("needs2fa"); return; }
    let live = true;
    setState((cur) => (cur === "needs2fa" ? "loading" : cur));
    // Promise.resolve: a throw inside the client becomes this section's error, never a crash of the People page around it.
    Promise.resolve().then(load).then((d) => { if (!live) return; setData(d); setState("ready"); }).catch((e: unknown) => {
      if (!live) return;
      const text = fail(e);
      if (text !== undefined) { setLoadError(text); setState("failed"); }
    });
    return () => { live = false; };
  }, [load, fail, twoFactor]);

  /** One write at a time; afterwards the list is read again so it shows what the server stored. */
  async function write(key: string, run: () => Promise<unknown>, done: string, onError?: (e: unknown) => string | undefined): Promise<boolean> {
    if (busyRef.current) return false;
    busyRef.current = true; setBusy(key); setStatus(undefined);
    try {
      await run();
      const d = await load();
      setData(d);
      setStatus({ ok: true, text: done });
      return true;
    } catch (e) {
      const text = onError?.(e) ?? fail(e);
      if (text !== undefined) setStatus({ ok: false, text });
      return false;
    } finally { busyRef.current = false; setBusy(undefined); }
  }

  if (state === "needs2fa") {
    return (
      <section className="people-roles" data-testid="roles-policies" aria-labelledby={`${ids}-title`}>
        <h2 id={`${ids}-title`}>{tr("roles.title")}</h2>
        <p className="admin-sub" role="note" data-testid="roles-policies-needs2fa">{tr("roles.needs2fa")}</p>
        {onSetUpTwoFactor ? <button type="button" data-testid="roles-policies-setup-2fa" onClick={onSetUpTwoFactor}>{tr("settings.export.setUp2fa")}</button> : null}
      </section>
    );
  }

  const custom = data?.custom;
  const roles: string[] = [...EDITABLE_ROLES, ...(custom ?? []).map((c) => c.name)];
  const tabs: string[] = [...roles, GROUPS_TAB];
  const shownTab = tabs.includes(tab) ? tab : "member";
  // "_groups": a custom role name never has "_", so its tab and panel ids never meet a role's
  const tabKey = (r: string) => (r === GROUPS_TAB ? "_groups" : r);
  const roleName = (r: string) => (r === GROUPS_TAB ? tr("roles.groups.tab") : r === "member" || r === "viewer" ? tr(`people.roles.role.${r}`) : custom?.find((c) => c.name === r)?.label ?? r);

  function onTabKey(e: KeyboardEvent<HTMLButtonElement>) {
    const i = tabs.indexOf(shownTab);
    const next = e.key === "ArrowRight" ? tabs[(i + 1) % tabs.length] : e.key === "ArrowLeft" ? tabs[(i - 1 + tabs.length) % tabs.length] : e.key === "Home" ? tabs[0] : e.key === "End" ? tabs[tabs.length - 1] : undefined;
    if (next === undefined) return;
    e.preventDefault(); setTab(next); setStatus(undefined); tabRefs.current[next]?.focus();
  }

  const resourceLabel = (res: string): string => {
    if (res === "*") return tr("roles.res.all");
    if ((RESOURCE_SCOPES as readonly string[]).includes(res)) return tr(`roles.res.${res.replace(":", ".")}` as TKey);
    const m = /^(room|agent):(.+)$/.exec(res);
    if (m?.[1] === "room") return tr("roles.res.room", { name: rooms?.find((r) => r.id === m[2])?.title ?? m[2]! });
    if (m?.[1] === "agent") return tr("roles.res.agent", { name: agents?.find((a) => a.id === m[2])?.name ?? m[2]! });
    return res;
  };

  return (
    <section className="people-roles" data-testid="roles-policies" aria-labelledby={`${ids}-title`} aria-busy={state === "loading" || undefined}>
      <h2 id={`${ids}-title`}>{tr("roles.title")}</h2>
      <p className="admin-sub page-lead">{tr("roles.lead")}</p>
      {/* The polite region is always there, so a line put into it is read out; an error is an alert. */}
      <p className="sr-only" role="status" data-testid="roles-policies-status">{status?.ok ? status.text : state === "loading" ? tr("roles.loading") : ""}</p>
      {status && !status.ok ? <p className="error" role="alert" data-testid="roles-policies-error">{status.text}</p> : null}
      {state === "failed" ? <p className="error" role="alert" data-testid="roles-policies-load-error">{loadError}</p> : null}
      {state === "ready" && data ? (
        <>
          <div className="roles-tabs-row">
            <div role="tablist" className="audit-tabs" aria-label={tr("roles.tabs")} data-testid="roles-policies-tabs">
              {tabs.map((r) => (
                <button key={r} type="button" role="tab" className="chip" id={`${ids}-tab-${tabKey(r)}`} data-testid={r === GROUPS_TAB ? "roles-policies-groups-tab" : `roles-policies-tab-${r}`} aria-selected={r === shownTab} aria-controls={`${ids}-panel-${tabKey(r)}`} tabIndex={r === shownTab ? 0 : -1}
                  ref={(el) => { tabRefs.current[r] = el; }} onClick={() => { setTab(r); setStatus(undefined); }} onKeyDown={onTabKey}>{roleName(r)}</button>
              ))}
            </div>
            {custom !== undefined ? (
              <button type="button" ref={newButtonRef} data-testid="roles-policies-new" aria-expanded={newOpen} aria-controls={`${ids}-new`} onClick={() => setNewOpen((o) => !o)}>{tr("roles.new")}</button>
            ) : null}
          </div>
          {custom !== undefined && newOpen ? (
            <NewRoleForm id={`${ids}-new`} busy={busy === "new-role"} existing={roles}
              onCancel={() => { setNewOpen(false); newButtonRef.current?.focus(); }}
              onCreate={async (role) => {
                const ok = await write("new-role", () => api.createRole(role), tr("roles.created", { role: role.label }), (e) =>
                  e instanceof ApiError && (e.code === "exists" || e.code === "builtin_role") ? tr("roles.err.exists") : undefined);
                if (ok) { setNewOpen(false); setTab(role.name); }
                return ok;
              }} />
          ) : null}
          {roles.map((r) => (
            <div key={r} role="tabpanel" id={`${ids}-panel-${r}`} aria-labelledby={`${ids}-tab-${r}`} hidden={r !== shownTab} data-testid={`roles-policies-panel-${r}`}>
              {r === shownTab ? (
                <RolePanel role={r} roleName={roleName(r)} base={baseOf(r, custom)} isCustom={!EDITABLE_ROLES.includes(r as EditableRole)} policies={data.policies}
                  busy={busy} resourceLabel={resourceLabel} rooms={rooms} agents={agents}
                  onTurnOff={(perm) => void write(`off-${perm}`, () => api.addPolicy({ principal: `role:${r}`, effect: "deny", perm, resource: "*" }), tr("roles.turnedOff", { perm: permLabel(perm) }))}
                  onTurnOn={(p) => void write(`off-${p.perm}`, () => api.deletePolicy(p.id!), tr("roles.turnedOn", { perm: permLabel(p.perm) }))}
                  onRemove={(p) => void write(`rm-${p.id}`, () => api.deletePolicy(p.id!), tr("roles.removed", { perm: permLabel(p.perm) }))}
                  onAdd={(perm, resource, effect) => write("add", () => api.addPolicy({ principal: `role:${r}`, effect, perm, resource: resource as Resource }), tr("roles.added", { perm: permLabel(perm) }), addError)}
                  confirming={confirmDelete === r} onAskDelete={() => setConfirmDelete(r)} onCancelDelete={() => setConfirmDelete(undefined)}
                  onDelete={() => void write(`del-${r}`, () => api.deleteRole(r), tr("roles.deleted", { role: roleName(r) }), (e) => {
                    if (!(e instanceof ApiError)) return undefined;
                    if (e.code === "role_in_use") {
                      const n = e.extra?.inUse;
                      const people = tr("roles.inUse", { n: String(n?.people ?? 0) });
                      return n && n.groups > 0 ? tr("roles.inUseBoth", { people, groups: tr("roles.inUseGroups", { n: String(n.groups) }) }) : people;
                    }
                    return e.code === "default_role" ? tr("roles.err.default") : undefined;
                  }).then((ok) => { setConfirmDelete(undefined); if (ok) { setTab("member"); tabRefs.current["member"]?.focus(); } })} />
              ) : null}
            </div>
          ))}
          <div role="tabpanel" id={`${ids}-panel-_groups`} aria-labelledby={`${ids}-tab-_groups`} hidden={shownTab !== GROUPS_TAB} data-testid="roles-policies-groups-panel">
            {shownTab === GROUPS_TAB ? (
              <GroupsPanel policies={data.policies} sources={data.sources} busy={busy} resourceLabel={resourceLabel} rooms={rooms} agents={agents}
                onRemove={(p) => void write(`rm-${p.id}`, () => api.deletePolicy(p.id!), tr("roles.removed", { perm: permLabel(p.perm) }))}
                onAdd={(perm, resource, effect, principal, group) => write("add", () => api.addPolicy({ principal, effect, perm, resource: resource as Resource }), tr("roles.groups.added", { perm: permLabel(perm), group }), addError)} />
            ) : null}
          </div>
        </>
      ) : null}
    </section>
  );
}

/** A refused policy add, in words; undefined leaves it to the section's own failure text. */
function addError(e: unknown): string | undefined {
  if (!(e instanceof ApiError)) return undefined;
  return e.code === "exists" ? t("roles.err.exists.policy") : e.code === "outside_ceiling" ? t("roles.ceiling") : e.code === "fixed_role" ? t("roles.err.fixed") : undefined;
}

/** #1672 criterion 5: what sign-in groups may do. Each stored `group:` row says Group (never Role), then which group, then the
 *  verb, place and effect, with Remove; then the add form, which asks for a source and the group's name first. */
function GroupsPanel({ policies, sources, busy, resourceLabel, rooms, agents, onRemove, onAdd }: {
  policies: readonly Policy[]; sources: readonly GroupSource[]; busy: string | undefined; resourceLabel: (r: string) => string;
  rooms?: readonly { id: string; title: string }[] | undefined; agents?: readonly { id: string; name: string }[] | undefined;
  onRemove: (p: Policy) => void;
  onAdd: (perm: Permission, resource: string, effect: PolicyEffect, principal: Principal, group: string) => Promise<boolean>;
}) {
  const tr = useT();
  const ids = useId();
  // an unknown source (removed since) reads by its id
  const sourceLabel = (id: string) => sources.find((s) => s.id === id)?.label ?? id;
  const rows = policies.flatMap((p) => { const g = !p.builtin && p.id ? groupOf(p.principal) : undefined; return g ? [{ p, g, source: sourceLabel(g.source) }] : []; })
    .sort((a, b) => a.g.group.localeCompare(b.g.group) || a.source.localeCompare(b.source) || POLICY_VERBS.indexOf(a.p.perm) - POLICY_VERBS.indexOf(b.p.perm));
  const disabled = busy !== undefined;

  return (
    <>
      <h3 id={`${ids}-title`}>{tr("roles.groups.title")}</h3>
      <p className="admin-sub">{tr("roles.groups.lead")}</p>
      {rows.length === 0 ? <p className="admin-sub" data-testid="roles-policies-groups-empty">{tr("roles.groups.empty")}</p> : (
        // a table like "Who can do what here": one row per stored group row, each column one thing, Remove in its own cell
        <div className="access-who-scroll" tabIndex={0} role="region" aria-labelledby={`${ids}-title`}>
          <table className="access-who-table roles-groups-table" data-testid="roles-policies-groups">
            <thead>
              <tr>
                <th scope="col">{tr("access.who.who")}</th>
                <th scope="col">{tr("access.group.source")}</th>
                <th scope="col">{tr("roles.add.perm")}</th>
                <th scope="col">{tr("roles.add.resource")}</th>
                <th scope="col">{tr("roles.add.effect")}</th>
                <th scope="col"><span className="sr-only">{tr("roles.remove")}</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ p, g, source }) => (
                <tr key={p.id} data-testid={`roles-policies-row-${p.id}`} data-principal={p.principal}>
                  <th scope="row"><span className="access-row-kind" data-testid="roles-policies-row-group-label">{tr("access.group.label")}</span> <span className="roles-row-who">{g.group}</span></th>
                  <td className="roles-row-source">{source}</td>
                  <td className="roles-row-perm">{permLabel(p.perm)}</td>
                  <td className="roles-row-res">{resourceLabel(p.resource)}</td>
                  <td className={`roles-row-effect access-cell-effect access-cell-${p.effect}`}>{p.effect === "deny" ? tr("roles.deny") : tr("roles.allow")}</td>
                  <td>
                    <button type="button" className="access-remove" data-testid={`roles-policies-remove-${p.id}`} aria-disabled={disabled || undefined}
                      aria-label={tr("roles.groups.remove.label", { perm: permLabel(p.perm), resource: resourceLabel(p.resource), group: g.group })}
                      onClick={() => { if (!disabled) onRemove(p); }}>{tr("roles.remove")}</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {sources.length === 0 ? <p className="admin-sub" role="note" data-testid="roles-policies-groups-none">{tr("access.group.none")}</p> : (
        <AddForm busy={busy === "add"} disabled={disabled} rooms={rooms} agents={agents} resourceLabel={resourceLabel} groupSources={sources}
          onAdd={(perm, res, effect, group) => (group ? onAdd(perm, res, effect, group.principal, group.name) : Promise.resolve(false))} />
      )}
    </>
  );
}

function RolePanel({ role, roleName, base, isCustom, policies, busy, resourceLabel, rooms, agents, onTurnOff, onTurnOn, onRemove, onAdd, confirming, onAskDelete, onCancelDelete, onDelete }: {
  role: string; roleName: string; base: EditableRole | undefined; isCustom: boolean; policies: readonly Policy[]; busy: string | undefined;
  resourceLabel: (r: string) => string;
  rooms?: readonly { id: string; title: string }[] | undefined; agents?: readonly { id: string; name: string }[] | undefined;
  onTurnOff: (perm: Permission) => void; onTurnOn: (mark: Policy) => void; onRemove: (p: Policy) => void;
  onAdd: (perm: Permission, resource: string, effect: PolicyEffect) => Promise<boolean>;
  confirming: boolean; onAskDelete: () => void; onCancelDelete: () => void; onDelete: () => void;
}) {
  const tr = useT();
  const ids = useId();
  const builtins = policies.filter((p) => p.builtin && base !== undefined && p.principal === `role:${base}`);
  const builtinPerms = new Set(builtins.map((p) => p.perm));
  const offMark = (perm: Permission) => policies.find((p) => isOffMark(p, role) && p.perm === perm);
  // a built-in verb's off mark shows as "off" on its row, not again among the stored rows
  const stored = policies.filter((p) => !p.builtin && p.principal === `role:${role}` && !(isOffMark(p, role) && builtinPerms.has(p.perm)));
  const disabled = busy !== undefined;

  return (
    <>
      <h3 id={`${ids}-builtin`}>{tr("roles.builtin.title", { role: roleName })}</h3>
      {builtins.length === 0 ? <p className="admin-sub" data-testid="roles-policies-builtin-empty">{tr("roles.builtin.empty")}</p> : (
        <ul className="roles-rows" aria-labelledby={`${ids}-builtin`} data-testid="roles-policies-builtin">
          {builtins.map((p) => {
            const mark = offMark(p.perm);
            const key = `${p.perm}|${p.resource}`;
            return (
              <li key={key} data-testid={`roles-policies-builtin-${p.perm}`} data-off={mark ? "true" : undefined}>
                <span className="roles-row-perm">{permLabel(p.perm)}</span>{" "}
                <span className="roles-row-res">{resourceLabel(p.resource)}</span>{" "}
                <span className="roles-row-effect">{mark ? tr("roles.off") : tr("roles.allow")}</span>{" "}
                <span className="admin-sub">{isCustom && base ? tr("roles.fromRole", { role: tr(`people.roles.role.${base}`) }) : tr("roles.locked")}</span>{" "}
                {mark
                  ? <button type="button" data-testid={`roles-policies-on-${p.perm}`} aria-disabled={disabled || undefined} aria-label={tr("roles.turnOn.label", { perm: permLabel(p.perm) })} onClick={() => { if (!disabled) onTurnOn(mark); }}>{tr("roles.turnOn")}</button>
                  : <button type="button" data-testid={`roles-policies-off-${p.perm}`} aria-disabled={disabled || undefined} aria-label={tr("roles.turnOff.label", { perm: permLabel(p.perm) })} onClick={() => { if (!disabled) onTurnOff(p.perm); }}>{tr("roles.turnOff")}</button>}
              </li>
            );
          })}
        </ul>
      )}
      <h3 id={`${ids}-stored`}>{tr("roles.stored.title")}</h3>
      {stored.length === 0 ? <p className="admin-sub" data-testid="roles-policies-stored-empty">{tr("roles.stored.empty")}</p> : (
        <ul className="roles-rows" aria-labelledby={`${ids}-stored`} data-testid="roles-policies-stored">
          {stored.map((p) => (
            <li key={p.id} data-testid={`roles-policies-row-${p.id}`}>
              <span className="roles-row-perm">{permLabel(p.perm)}</span>{" "}
              <span className="roles-row-res">{resourceLabel(p.resource)}</span>{" "}
              <span className="roles-row-effect">{p.effect === "deny" ? tr("roles.deny") : tr("roles.allow")}</span>{" "}
              <button type="button" data-testid={`roles-policies-remove-${p.id}`} aria-disabled={disabled || undefined} aria-label={tr("roles.remove.label", { perm: permLabel(p.perm), resource: resourceLabel(p.resource) })} onClick={() => { if (!disabled) onRemove(p); }}>{tr("roles.remove")}</button>
            </li>
          ))}
        </ul>
      )}
      <AddForm busy={busy === "add"} disabled={disabled} rooms={rooms} agents={agents} resourceLabel={resourceLabel} onAdd={onAdd} />
      {isCustom ? (
        confirming
          ? <InlineConfirm ask={tr("roles.delete.ask", { role: roleName })} cancelTestid="roles-policies-delete-cancel" onCancel={onCancelDelete} busy={busy === `del-${role}`}>
              <button type="button" className="danger" data-testid="roles-policies-delete-confirm" aria-disabled={disabled || undefined} onClick={() => { if (!disabled) onDelete(); }}>{tr("roles.delete")}</button>
            </InlineConfirm>
          : <button type="button" className="danger" data-testid="roles-policies-delete" aria-disabled={disabled || undefined} onClick={() => { if (!disabled) onAskDelete(); }}>{tr("roles.delete.label", { role: roleName })}</button>
      ) : null}
    </>
  );
}

function AddForm({ busy, disabled, rooms, agents, resourceLabel, groupSources: sources, onAdd }: {
  busy: boolean; disabled: boolean;
  rooms?: readonly { id: string; title: string }[] | undefined; agents?: readonly { id: string; name: string }[] | undefined;
  resourceLabel: (r: string) => string;
  /** Given: the row is for a sign-in group, picked first (a source, then the group's name). */
  groupSources?: readonly GroupSource[] | undefined;
  onAdd: (perm: Permission, resource: string, effect: PolicyEffect, group?: { principal: Principal; name: string }) => Promise<boolean>;
}) {
  const tr = useT();
  const ids = useId();
  const [group, setGroup] = useState<GroupPick>({ source: "", group: "" });
  const [groupInvalid, setGroupInvalid] = useState(false);
  const groupRef = useRef<HTMLInputElement | null>(null);
  const [perm, setPerm] = useState<Permission>("room.read");
  const [resource, setResource] = useState("*");
  const [effect, setEffect] = useState<PolicyEffect>("allow");
  const ownerOnly = OWNER_ONLY_VERBS.includes(perm);
  const choices: string[] = ["*", ...RESOURCE_SCOPES.filter((s) => resourceFits(perm, s)),
    ...(PERMISSIONS[perm].resourceKinds.includes("room") ? (rooms ?? []).map((r) => `room:${r.id}`) : []),
    ...(PERMISSIONS[perm].resourceKinds.includes("agent") ? (agents ?? []).map((a) => `agent:${a.id}`) : [])].filter((r) => resourceFits(perm, r));
  const res = choices.includes(resource) ? resource : "*";
  const blocked = disabled || ownerOnly;

  return (
    <form className="roles-add" aria-labelledby={`${ids}-title`} data-testid="roles-policies-add" onSubmit={(e) => {
      e.preventDefault();
      if (blocked) return;
      if (sources) {
        const principal = groupPrincipal({ source: group.source || sources[0]?.id || "", group: group.group });
        setGroupInvalid(!principal);
        if (!principal) { groupRef.current?.focus(); return; }
        const name = group.group.trim();
        void onAdd(perm, res, effect, { principal, name }).then((ok) => { if (ok) { setResource("*"); setEffect("allow"); setGroup((g) => ({ ...g, group: "" })); } });
        return;
      }
      void onAdd(perm, res, effect).then((ok) => { if (ok) { setResource("*"); setEffect("allow"); } });
    }}>
      <h3 id={`${ids}-title`}>{tr("roles.add")}</h3>
      <div className="roles-add-fields">
        {sources ? <GroupPicker ref={groupRef} idBase={ids} testid="roles-policies-add" sources={sources} value={group} invalid={groupInvalid}
          onChange={(v) => { setGroup(v); if (groupInvalid) setGroupInvalid(false); }} /> : null}
        <div className="group-pick-field">
          <label htmlFor={`${ids}-perm`}>{tr("roles.add.perm")}</label>
          <select id={`${ids}-perm`} data-testid="roles-policies-add-perm" value={perm} aria-describedby={ownerOnly ? `${ids}-ceiling` : undefined} onChange={(e) => setPerm(e.target.value as Permission)}>
            {POLICY_VERBS.map((v) => <option key={v} value={v}>{OWNER_ONLY_VERBS.includes(v) ? tr("roles.add.ownerOnlyOption", { perm: permLabel(v) }) : permLabel(v)}</option>)}
          </select>
        </div>
        <div className="group-pick-field">
          <label htmlFor={`${ids}-res`}>{tr("roles.add.resource")}</label>
          <select id={`${ids}-res`} data-testid="roles-policies-add-resource" value={res} onChange={(e) => setResource(e.target.value)}>
            {choices.map((r) => <option key={r} value={r}>{resourceLabel(r)}</option>)}
          </select>
        </div>
        <div className="group-pick-field">
          <label htmlFor={`${ids}-effect`}>{tr("roles.add.effect")}</label>
          <select id={`${ids}-effect`} data-testid="roles-policies-add-effect" value={effect} onChange={(e) => setEffect(e.target.value as PolicyEffect)}>
            <option value="allow">{tr("roles.allow")}</option>
            <option value="deny">{tr("roles.deny")}</option>
          </select>
        </div>
        <button type="submit" className="field-row-button" data-testid="roles-policies-add-submit" aria-disabled={blocked || undefined} aria-describedby={ownerOnly ? `${ids}-ceiling` : undefined}>{busy ? tr("roles.adding") : tr("roles.add")}</button>
      </div>
      {ownerOnly ? <p className="admin-sub" id={`${ids}-ceiling`} data-testid="roles-policies-ceiling">{tr("roles.ceiling")}</p> : null}
    </form>
  );
}

function NewRoleForm({ id, busy, existing, onCancel, onCreate }: {
  id: string; busy: boolean; existing: readonly string[];
  onCancel: () => void; onCreate: (role: CustomRole) => Promise<boolean>;
}) {
  const tr = useT();
  const ids = useId();
  const [name, setName] = useState("");
  const [label, setLabel] = useState("");
  const [base, setBase] = useState<EditableRole>("member");
  const [problem, setProblem] = useState<"name" | "label" | "exists" | undefined>(undefined);
  const nameRef = useRef<HTMLInputElement | null>(null);
  const labelRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => { nameRef.current?.focus(); }, []);

  return (
    <form id={id} className="roles-new" aria-labelledby={`${ids}-title`} data-testid="roles-policies-new-form"
      onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); onCancel(); } }}
      onSubmit={(e) => {
        e.preventDefault();
        if (busy) return;
        const n = name.trim(), l = label.trim();
        const p = existing.includes(n) || BUILTIN_NAMES.includes(n) ? "exists" : !isCustomRoleName(n) ? "name" : l.length === 0 || l.length > CUSTOM_ROLE_LABEL_MAX ? "label" : undefined;
        setProblem(p);
        if (p) { (p === "label" ? labelRef : nameRef).current?.focus(); return; }
        void onCreate({ name: n, label: l, base });
      }}>
      <h3 id={`${ids}-title`}>{tr("roles.new")}</h3>
      <label htmlFor={`${ids}-label`}>{tr("roles.new.label")}</label>
      <input id={`${ids}-label`} ref={labelRef} data-testid="roles-policies-new-label" value={label} maxLength={CUSTOM_ROLE_LABEL_MAX} aria-invalid={problem === "label" || undefined} aria-describedby={problem === "label" ? `${ids}-err` : undefined} onChange={(e) => setLabel(e.target.value)} />
      <label htmlFor={`${ids}-name`}>{tr("roles.new.name")}</label>
      <input id={`${ids}-name`} ref={nameRef} data-testid="roles-policies-new-name" value={name} autoCapitalize="off" spellCheck={false} aria-invalid={problem === "name" || problem === "exists" || undefined} aria-describedby={`${ids}-name-hint${problem === "name" || problem === "exists" ? ` ${ids}-err` : ""}`} onChange={(e) => setName(e.target.value)} />
      <p className="admin-sub" id={`${ids}-name-hint`}>{tr("roles.new.name.hint")}</p>
      <label htmlFor={`${ids}-base`}>{tr("roles.new.base")}</label>
      <select id={`${ids}-base`} data-testid="roles-policies-new-base" value={base} onChange={(e) => setBase(e.target.value as EditableRole)}>
        {EDITABLE_ROLES.map((r) => <option key={r} value={r}>{tr(`people.roles.role.${r}`)}</option>)}
      </select>
      {problem ? <p className="error" role="alert" id={`${ids}-err`} data-testid="roles-policies-new-error">{tr(problem === "name" ? "roles.err.name" : problem === "exists" ? "roles.err.exists" : "roles.err.label")}</p> : null}
      <button type="submit" data-testid="roles-policies-new-submit" aria-disabled={busy || undefined}>{busy ? tr("roles.creating") : tr("roles.create")}</button>
      <button type="button" data-testid="roles-policies-new-cancel" onClick={onCancel}>{tr("roles.cancel")}</button>
    </form>
  );
}
