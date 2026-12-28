// #1633 (D1632 §5 slice 6) [automapal-orcie-fe-3]: Settings → People → Roles. The owner narrows what `member` and `viewer`
// see, one checkbox per key. Only a role's ceiling is offered (from the server, never an owner-only key), so a key can be
// added back only up to the ceiling. Saving needs the owner's second step; without it the section says so.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { ApiError, SignedOutError, type Api, type RoleGrant } from "./api";
import { EDITABLE_ROLES, type EditableRole, type PermissionKey } from "./contract";
import { tryAgainText } from "./notEncrypted";
import { t, useT, type TKey } from "./i18n";

type Status = { role: EditableRole; ok: boolean; text: string } | undefined;

export function RolesSection({ api, onSignedOut }: { api: Api; onSignedOut: () => void }) {
  const tr = useT();
  const [roles, setRoles] = useState<Record<EditableRole, RoleGrant> | undefined>(undefined);
  const [picked, setPicked] = useState<Record<EditableRole, readonly PermissionKey[]> | undefined>(undefined);
  const [saving, setSaving] = useState<EditableRole | undefined>(undefined);
  const [status, setStatus] = useState<Status>(undefined);
  const savingRef = useRef(false);
  const idBase = useId();

  const fail = useCallback((e: unknown, role?: EditableRole) => {
    if (e instanceof SignedOutError) { onSignedOut(); return; }
    if (e instanceof ApiError && (e.code === "2fa_setup_required" || e.code === "not_enrolled")) { setStatus({ role: role ?? "member", ok: false, text: t("people.roles.needs2fa") }); return; }
    setStatus({ role: role ?? "member", ok: false, text: tryAgainText(e) });
  }, [onSignedOut]);

  useEffect(() => {
    let live = true;
    // Promise.resolve: a throw inside rolePerms becomes this section's error, never a crash of the People page around it.
    // The picked lists are read before setRoles, so a malformed answer fails here and lands in .catch, never in render.
    Promise.resolve().then(() => api.rolePerms()).then((r) => { if (!live) return; const picked = { member: [...r.member.perms], viewer: [...r.viewer.perms] }; setRoles(r); setPicked(picked); }).catch((e: unknown) => { if (live) fail(e); });
    return () => { live = false; };
  }, [api, fail]);

  function toggle(role: EditableRole, key: PermissionKey, on: boolean) {
    setPicked((cur) => {
      if (!cur || !roles) return cur;
      const next = on ? [...cur[role], key] : cur[role].filter((k) => k !== key);
      return { ...cur, [role]: roles[role].ceiling.filter((k) => next.includes(k)) };
    });
    setStatus(undefined);
  }

  async function save(role: EditableRole) {
    if (savingRef.current || !picked || !roles) return;
    savingRef.current = true; setSaving(role); setStatus(undefined);
    try {
      const saved = await api.saveRolePerms(role, picked[role], roles[role].ceiling);
      setRoles((cur) => (cur ? { ...cur, [role]: { ...cur[role], perms: saved } } : cur));
      setPicked((cur) => (cur ? { ...cur, [role]: saved } : cur));
      setStatus({ role, ok: true, text: tr("people.roles.saved", { role: tr(`people.roles.role.${role}` as TKey) }) });
    } catch (e) { fail(e, role); }
    finally { savingRef.current = false; setSaving(undefined); }
  }

  return (
    <section className="people-roles" data-testid="people-roles" aria-labelledby={`${idBase}-title`}>
      <h2 id={`${idBase}-title`}>{tr("people.roles.title")}</h2>
      <p className="admin-sub page-lead">{tr("people.roles.lead")}</p>
      {/* The polite region is always there, so a saved line put into it is read out; an error is an alert. */}
      <div role="status" data-testid="roles-status">{status?.ok ? <p className="admin-ok">{status.text}</p> : null}</div>
      {status && !status.ok ? <p className="error" role="alert" data-testid="roles-error">{status.text}</p> : null}
      {!picked || !roles ? <p role="status">{tr("common.loading")}</p> : EDITABLE_ROLES.map((role) => {
        const changed = picked[role].join() !== roles[role].perms.join();
        const hint = `${idBase}-${role}-hint`;
        return (
          <fieldset key={role} className="roles-role" data-testid={`roles-role-${role}`} aria-describedby={hint}>
            <legend>{tr(`people.roles.role.${role}` as TKey)}</legend>
            <p className="admin-sub" id={hint}>{tr(`people.roles.role.${role}.hint` as TKey)}</p>
            <ul className="roles-perms">
              {roles[role].ceiling.map((key) => (
                <li key={key}>
                  <label><input type="checkbox" data-testid={`roles-perm-${role}-${key}`} checked={picked[role].includes(key)}
                    onChange={(e) => toggle(role, key, e.currentTarget.checked)} /> {tr(`people.roles.perm.${key}` as TKey)}</label>
                </li>
              ))}
            </ul>
            <button type="button" data-testid={`roles-save-${role}`} aria-disabled={saving !== undefined || !changed}
              onClick={() => { if (changed) void save(role); }}>{saving === role ? tr("people.roles.saving") : tr("people.roles.save")}</button>
          </fieldset>
        );
      })}
    </section>
  );
}
