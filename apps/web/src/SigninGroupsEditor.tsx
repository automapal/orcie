// #1632 slice 4 [automapal-orcie-frontend]: Settings → Sign-in, one source's group-to-role map (design d1632 §3). A sign-in
// can report the groups a person is in; the owner maps a group to member or viewer, and the highest mapped role applies on
// each sign-in. GET /api/settings/signin/:id/groups reads the map; Save sends the whole list with PUT (at most 200 rows, each
// group once, 1-128 characters). The server asks for two-step first (403 2fa_setup_required), said in words like the switch.
import { useEffect, useId, useRef, useState } from "react";
import { ApiError, SIGNIN_GROUP_LEN_MAX, SIGNIN_GROUPS_MAX, SignedOutError, isSigninGroupName, type Api } from "./api";
import type { SigninGroupRole } from "./contract";
import { tryAgainText } from "./notEncrypted";
import { t, useT } from "./i18n";

type Row = { key: number; group: string; role: SigninGroupRole["role"] };

/** The words for a refused read or save of the map. Undefined for the two-step prompt, which asks by itself. */
export function signinGroupsError(e: unknown): string | undefined {
  if (e instanceof ApiError && e.code === "2fa_required") return undefined;
  if (e instanceof ApiError && (e.code === "2fa_setup_required" || e.code === "not_enrolled")) return t("settings.signin.groups.needs2fa");
  if (e instanceof ApiError && (e.code === "not_found" || e.status === 404)) return t("settings.signin.groups.gone");
  if (e instanceof ApiError && (e.code === "bad_request" || e.status === 400)) return t("settings.signin.groups.refused", { max: SIGNIN_GROUPS_MAX, len: SIGNIN_GROUP_LEN_MAX });
  return tryAgainText(e);
}

/** What is wrong with the list as typed, or undefined when it can be sent. */
function problemOf(rows: readonly Row[]): { key?: number; text: string } | undefined {
  if (rows.length > SIGNIN_GROUPS_MAX) return { text: t("settings.signin.groups.tooMany", { max: SIGNIN_GROUPS_MAX }) };
  const seen = new Set<string>();
  for (const r of rows) {
    const g = r.group.trim();
    if (g === "") return { key: r.key, text: t("settings.signin.groups.empty") };
    if (!isSigninGroupName(g)) return { key: r.key, text: t("settings.signin.groups.badName", { len: SIGNIN_GROUP_LEN_MAX }) };
    if (seen.has(g)) return { key: r.key, text: t("settings.signin.groups.twice", { group: g }) };
    seen.add(g);
  }
  return undefined;
}

export function SigninGroupsEditor({ api, sourceId, label, onSignedOut }: { api: Api; sourceId: string; label: string; onSignedOut: () => void }) {
  const tr = useT();
  const uid = useId();
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<readonly SigninGroupRole[] | null>(null); // null: not read yet
  const [rows, setRows] = useState<Row[]>([]);
  const [note, setNote] = useState<{ ok: boolean; text: string; key?: number } | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false); // #858: a second press before the re-render is ignored
  const nextKey = useRef(0);
  const box = useRef<HTMLDivElement>(null);
  const focusName = useRef<number | undefined>(undefined);
  const toRows = (g: readonly SigninGroupRole[]): Row[] => g.map((x) => ({ key: nextKey.current++, group: x.group, role: x.role }));

  useEffect(() => {
    if (!open || saved !== null) return;
    let live = true;
    Promise.resolve().then(() => api.signinGroups(sourceId)).then((g) => { if (live) { setSaved(g); setRows(toRows(g)); } }, (e) => {
      if (!live) return;
      if (e instanceof SignedOutError) { onSignedOut(); return; }
      setNote({ ok: false, text: signinGroupsError(e) ?? tryAgainText(e) });
    });
    return () => { live = false; };
  }, [open, saved, api, sourceId, onSignedOut]);

  useEffect(() => {
    if (focusName.current === undefined) return;
    const k = focusName.current; focusName.current = undefined;
    box.current?.querySelector<HTMLInputElement>(`[data-key="${k}"] [data-testid="signin-group-name"]`)?.focus();
  }, [rows]);

  const edit = (key: number, patch: Partial<Omit<Row, "key">>) => { setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r))); setNote(undefined); };
  const add = () => {
    if (busyRef.current || rows.length >= SIGNIN_GROUPS_MAX) return;
    const key = nextKey.current++;
    focusName.current = key;
    setRows((rs) => [...rs, { key, group: "", role: "member" }]); setNote(undefined);
  };
  const remove = (key: number) => {
    if (busyRef.current) return;
    const i = rows.findIndex((r) => r.key === key);
    const next = rows[i + 1] ?? rows[i - 1];
    setRows((rs) => rs.filter((r) => r.key !== key)); setNote(undefined);
    if (next) focusName.current = next.key; else box.current?.querySelector<HTMLButtonElement>('[data-testid="signin-groups-add"]')?.focus();
  };
  const cancel = () => {
    if (busyRef.current) return;
    setRows(toRows(saved ?? [])); setNote(undefined); setOpen(false);
  };
  async function save() {
    if (busyRef.current) return;
    const bad = problemOf(rows);
    if (bad) { setNote({ ok: false, ...bad }); return; }
    busyRef.current = true; setBusy(true); setNote(undefined);
    try {
      const g = await api.setSigninGroups(sourceId, rows.map((r) => ({ group: r.group.trim(), role: r.role })));
      setSaved(g); setRows(toRows(g));
      setNote({ ok: true, text: t("settings.signin.groups.saved", { label }) });
    } catch (e) {
      if (e instanceof SignedOutError) { onSignedOut(); return; }
      const text = signinGroupsError(e);
      if (text !== undefined) setNote({ ok: false, text });
    } finally { busyRef.current = false; setBusy(false); }
  }

  const editorId = `${uid}-groups`, noteId = `${uid}-note`, leadId = `${uid}-lead`;
  const full = rows.length >= SIGNIN_GROUPS_MAX;
  return (
    <div className="signin-groups">
      <button type="button" data-testid={`signin-groups-open-${sourceId}`} aria-expanded={open} aria-controls={open ? editorId : undefined}
        onClick={() => (open ? cancel() : setOpen(true))}>{tr("settings.signin.groups.open", { label })}</button>
      {open ? (
        <div ref={box} id={editorId} role="group" aria-label={tr("settings.signin.groups.title", { label })} aria-describedby={leadId} data-testid={`signin-groups-${sourceId}`}>
          <p className="admin-sub" id={leadId}>{tr("settings.signin.groups.lead")}</p>
          {note ? <p className={note.ok ? "admin-ok" : "error"} role={note.ok ? "status" : "alert"} id={noteId} data-testid="signin-groups-note">{note.text}</p> : null}
          {saved === null ? (note ? null : <p role="status">{tr("common.loading")}</p>) : (
            <>
              {rows.length === 0 ? <p className="admin-sub" data-testid="signin-groups-none">{tr("settings.signin.groups.none")}</p> : (
                <ul className="provider-list">
                  {rows.map((r, i) => {
                    const nameLabel = tr("settings.signin.groups.name", { n: i + 1 });
                    const wrong = note && !note.ok && note.key === r.key;
                    return (
                      <li key={r.key} className="provider-row" data-testid="signin-group-row" data-key={r.key}>
                        <input type="text" data-testid="signin-group-name" aria-label={nameLabel} value={r.group} maxLength={SIGNIN_GROUP_LEN_MAX + 64}
                          spellCheck={false} autoComplete="off" placeholder={tr("settings.signin.groups.placeholder")}
                          aria-invalid={wrong ? true : undefined} aria-describedby={wrong ? noteId : undefined}
                          onChange={(ev) => edit(r.key, { group: ev.currentTarget.value })} />
                        <select data-testid="signin-group-role" aria-label={tr("settings.signin.groups.role", { n: i + 1 })} value={r.role}
                          onChange={(ev) => edit(r.key, { role: ev.currentTarget.value === "viewer" ? "viewer" : "member" })}>
                          <option value="member">{tr("people.roles.role.member")}</option>
                          <option value="viewer">{tr("people.roles.role.viewer")}</option>
                        </select>
                        <button type="button" data-testid="signin-group-remove" aria-disabled={busy} aria-label={tr("settings.signin.groups.remove", { n: i + 1 })}
                          onClick={() => remove(r.key)}>{tr("settings.signin.groups.removeShort")}</button>
                      </li>
                    );
                  })}
                </ul>
              )}
              <p className="admin-sub" data-testid="signin-groups-count">{tr("settings.signin.groups.count", { count: rows.length, max: SIGNIN_GROUPS_MAX })}</p>
              <div className="admin-actions">
                <button type="button" data-testid="signin-groups-add" aria-disabled={busy || full} aria-describedby={full ? `${uid}-full` : undefined} onClick={add}>{tr("settings.signin.groups.add")}</button>
                {full ? <span className="hint" id={`${uid}-full`} data-testid="signin-groups-full">{tr("settings.signin.groups.tooMany", { max: SIGNIN_GROUPS_MAX })}</span> : null}
                <button type="button" className="primary" data-testid="signin-groups-save" aria-disabled={busy} aria-describedby={note && !note.ok ? noteId : undefined} onClick={() => void save()}>
                  {tr(busy ? "settings.signin.groups.saving" : "settings.signin.groups.save")}</button>
                <button type="button" data-testid="signin-groups-cancel" aria-disabled={busy} onClick={cancel}>{tr("common.cancel")}</button>
              </div>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
