// #1660 slice 2 [automapal-orcie-fe-3]: Settings → Sign-in → Sessions (design d1660 §2). The owner sets how long a sign-in
// lasts for the workspace (idle, longest, renew on activity) and, per sign-in method, an override where a blank field means
// "same as the workspace". Saved whole with PUT /api/settings/sessions, after the contract's own check. Shortening a limit
// can end sessions at their next request: that is a warning next to Save, not a confirm dialog. Plain-http LAN keeps its
// ceiling (20 min idle, 2 h longest), shown as a note and, on a LAN listener, as the value that actually applies here.
// A server without the route shows nothing.
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ApiError, SignedOutError, type Api, type SessionPolicyView } from "./api";
import {
  SESSION_BUILTIN_SOURCES, SESSION_POLICY_LIMITS, effectiveSessionPolicy, isPluginSessionSource, validateSessionPolicy,
  type SessionPolicy, type SessionPolicyOverride, type SessionPolicySettings, type SigninSourceSetting,
} from "./contract";
import { onLanListener, tryAgainText } from "./notEncrypted";
import { t, useT } from "./i18n";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
/** The plain-http LAN ceiling (server.ts, LAN clamp). */
export const LAN_CLAMP = { idleMs: 20 * MIN, maxMs: 2 * HOUR } as const;
const UNITS = ["min", "h", "d"] as const;
type Unit = (typeof UNITS)[number];
const UNIT_MS: Record<Unit, number> = { min: MIN, h: HOUR, d: DAY };

/** A duration as typed: a whole number and a unit. `n === ""` on an override means "same as the workspace". */
export interface Dur { readonly n: string; readonly unit: Unit }
type Renew = "same" | "on" | "off";
interface DraftOverride { readonly source: string; readonly idle: Dur; readonly max: Dur; readonly renew: Renew; readonly recheckMs?: number; readonly graceMs?: number }
interface Draft { readonly idle: Dur; readonly max: Dur; readonly renew: boolean; readonly overrides: readonly DraftOverride[] }

/** The largest unit that holds `ms` exactly (minutes otherwise). */
export function durOf(ms: number): Dur {
  const unit: Unit = ms % DAY === 0 ? "d" : ms % HOUR === 0 ? "h" : "min";
  return { n: String(Math.round(ms / UNIT_MS[unit])), unit };
}
const msOf = (d: Dur): number | undefined => (/^\d{1,6}$/.test(d.n.trim()) ? Number(d.n.trim()) * UNIT_MS[d.unit] : undefined);

/** "14 days", "90 minutes": the largest exact unit, in words. */
export function durText(ms: number): string {
  const d = durOf(ms);
  return t(d.unit === "d" ? "settings.sessions.days" : d.unit === "h" ? "settings.sessions.hours" : "settings.sessions.minutes", { count: Number(d.n) });
}

function draftOf(v: SessionPolicySettings): Draft {
  const w = v.workspace;
  return {
    idle: durOf(w.idleMs), max: durOf(w.maxMs), renew: w.renew,
    overrides: v.overrides.map((o) => ({
      source: o.source,
      idle: o.idleMs === undefined ? { n: "", unit: durOf(w.idleMs).unit } : durOf(o.idleMs),
      max: o.maxMs === undefined ? { n: "", unit: durOf(w.maxMs).unit } : durOf(o.maxMs),
      renew: o.renew === undefined ? "same" : o.renew ? "on" : "off",
      ...(o.recheckMs !== undefined ? { recheckMs: o.recheckMs } : {}), ...(o.graceMs !== undefined ? { graceMs: o.graceMs } : {}),
    })),
  };
}

/** The PUT body, or the first field that isn't a whole number. Re-check, grace and geo are kept as saved (not on this form). */
function bodyOf(d: Draft, saved: SessionPolicySettings): { ok: true; body: SessionPolicySettings } | { ok: false; field: string } {
  const idleMs = msOf(d.idle), maxMs = msOf(d.max);
  if (idleMs === undefined) return { ok: false, field: "workspace.idleMs" };
  if (maxMs === undefined) return { ok: false, field: "workspace.maxMs" };
  const overrides: SessionPolicyOverride[] = [];
  for (let i = 0; i < d.overrides.length; i++) {
    const o = d.overrides[i]!;
    const oi = o.idle.n.trim() === "" ? undefined : msOf(o.idle);
    if (o.idle.n.trim() !== "" && oi === undefined) return { ok: false, field: `overrides[${i}].idleMs` };
    const om = o.max.n.trim() === "" ? undefined : msOf(o.max);
    if (o.max.n.trim() !== "" && om === undefined) return { ok: false, field: `overrides[${i}].maxMs` };
    overrides.push({
      source: o.source, ...(oi !== undefined ? { idleMs: oi } : {}), ...(om !== undefined ? { maxMs: om } : {}),
      ...(o.renew !== "same" ? { renew: o.renew === "on" } : {}),
      ...(o.recheckMs !== undefined ? { recheckMs: o.recheckMs } : {}), ...(o.graceMs !== undefined ? { graceMs: o.graceMs } : {}),
    });
  }
  return { ok: true, body: { workspace: { ...saved.workspace, idleMs, maxMs, renew: d.renew }, overrides } };
}

/** What a refused field means, in words. */
function fieldText(field: string, kind: "number" | "range"): string {
  if (kind === "number") return t("settings.sessions.wholeNumber");
  if (/\.idleMs$/.test(field)) return t("settings.sessions.idleRange", { min: durText(SESSION_POLICY_LIMITS.idleMs.min), max: durText(SESSION_POLICY_LIMITS.idleMs.max) });
  if (/\.maxMs$/.test(field)) return t("settings.sessions.maxRange", { max: durText(SESSION_POLICY_LIMITS.maxMs.max) });
  return t("settings.sessions.invalid");
}

/** The words for a refused save. Undefined for the two-step prompt, which asks by itself. */
export function sessionSaveError(e: unknown): string | undefined {
  if (e instanceof ApiError && e.code === "2fa_required") return undefined;
  if (e instanceof ApiError && e.code === "2fa_setup_required") return t("settings.sessions.needs2fa");
  if (e instanceof ApiError && e.status === 400 && e.code === "policy_invalid") return fieldText(e.extra?.policyField ?? "", "range");
  return tryAgainText(e);
}

/** True when some source's sessions would end sooner: a shorter idle or longest time, or renew turned off. */
export function shortens(before: SessionPolicySettings, after: SessionPolicySettings, defaults: SessionPolicy, sources: readonly string[]): boolean {
  const all = new Set([...sources, ...before.overrides.map((o) => o.source), ...after.overrides.map((o) => o.source)]);
  for (const s of all) {
    const a = effectiveSessionPolicy(before.workspace, before.overrides.find((o) => o.source === s), defaults);
    const b = effectiveSessionPolicy(after.workspace, after.overrides.find((o) => o.source === s), defaults);
    if (b.idleMs < a.idleMs || b.maxMs < a.maxMs || (a.renew && !b.renew)) return true;
  }
  return false;
}

const lanClamped = (p: SessionPolicy) => ({ idleMs: Math.min(p.idleMs, LAN_CLAMP.idleMs), maxMs: Math.min(p.maxMs, LAN_CLAMP.maxMs) });

export function SessionPolicySection({ api, onSignedOut }: { api: Api; onSignedOut: () => void }) {
  const tr = useT();
  const [saved, setSaved] = useState<SessionPolicyView | undefined | null>(null); // null: loading; undefined: not served
  const [plugins, setPlugins] = useState<readonly SigninSourceSetting[]>([]);
  const [loadFailed, setLoadFailed] = useState(false);
  const [draft, setDraft] = useState<Draft | undefined>(undefined);
  const [note, setNote] = useState<{ ok: boolean; text: string; field?: string } | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false); // #858: a second press before the re-render is ignored; Save stays focusable (aria-disabled).
  const [saying, setSaying] = useState("");
  const [adding, setAdding] = useState("");
  const uid = useId();
  const ids = {
    heading: `${uid}-h`, note: `${uid}-note`, shorter: `${uid}-shorter`, lan: `${uid}-lan`, add: `${uid}-add`,
    field: (f: string) => `${uid}-${f.replace(/[^A-Za-z0-9]/g, "-")}`,
  };
  // The ceiling is for plain http only: LAN over https keeps its own 30-day window (server.ts, LAN clamp).
  const lan = onLanListener(api.listener) && window.location.protocol !== "https:";

  useEffect(() => {
    let live = true;
    Promise.resolve().then(() => api.sessionPolicy()).then((v) => { if (live) { setSaved(v); if (v) setDraft(draftOf(v)); } }, (e) => {
      if (!live) return;
      if (e instanceof SignedOutError) { onSignedOut(); return; }
      setLoadFailed(true); setNote({ ok: false, text: tryAgainText(e) });
    });
    // Plugin sign-in methods, for their labels and as override choices; the form works without them.
    Promise.resolve().then(() => api.signinSettings()).then((v) => { if (live && v) setPlugins(v.sources.filter((s) => isPluginSessionSource(s.id))); }, () => undefined);
    return () => { live = false; };
  }, [api, onSignedOut]);

  const label = (s: string): string => {
    if (s === "google") return t("settings.signin.google");
    if (s === "password") return t("settings.signin.password");
    if (s === "lan") return t("settings.sessions.source.lan");
    if (s === "automapal") return t("settings.sessions.source.automapal");
    return plugins.find((p) => p.id === s)?.label ?? s;
  };
  const sources = useMemo(() => [...SESSION_BUILTIN_SOURCES, ...plugins.map((p) => p.id)], [plugins]);

  const built = saved && draft ? bodyOf(draft, saved) : undefined;
  const checked = built?.ok ? validateSessionPolicy(built.body) : undefined;
  const fieldError = built && !built.ok ? { field: built.field, text: fieldText(built.field, "number") }
    : checked && !checked.ok ? { field: checked.field, text: fieldText(checked.field, "range") } : undefined;
  const dirty = !!saved && !!draft && (!built?.ok || JSON.stringify(built.body) !== JSON.stringify({ workspace: saved.workspace, overrides: saved.overrides }));
  const shorter = !!saved && !!built?.ok && dirty && shortens(saved, built.body, saved.defaults, sources);
  // The field the shown note is about: a server refusal until the next edit, else what the form itself finds.
  const badField = note && !note.ok ? note.field : undefined;

  const edit = (f: (d: Draft) => Draft) => { setDraft((d) => (d ? f(d) : d)); setNote(undefined); };
  const editOverride = (i: number, f: (o: DraftOverride) => DraftOverride) =>
    edit((d) => ({ ...d, overrides: d.overrides.map((o, j) => (j === i ? f(o) : o)) }));
  // [automapal-orcie-fe-2] Focus moves right after the render that shows its target, not on a timer: Chromium throttles timers
  // on a hidden or covered page (the release Mac), and a late timer took focus back from Save after the owner had moved on.
  const [focusTo, setFocusTo] = useState<{ id: string } | undefined>(undefined);
  useEffect(() => { if (focusTo) document.getElementById(focusTo.id)?.focus(); }, [focusTo]);
  const focusLater = (id: string) => setFocusTo({ id });
  /** The input a policy field names, as its element id (overrides[i] → that row's source). */
  const inputOf = (field: string): string | undefined => {
    const m = /^(workspace|overrides\[(\d+)\])\.(idleMs|maxMs)$/.exec(field);
    if (!m) return undefined;
    if (m[1] === "workspace") return ids.field(`ws-${m[3]}`);
    const o = draft?.overrides[Number(m[2])];
    return o ? ids.field(`o-${o.source}-${m[3]}`) : undefined;
  };

  const save = async () => {
    if (busyRef.current || !saved || !draft) return;
    if (fieldError) {
      setNote({ ok: false, text: fieldError.text, field: fieldError.field });
      const id = inputOf(fieldError.field); if (id) focusLater(id);
      return;
    }
    if (!built?.ok) return;
    busyRef.current = true; setBusy(true); setNote(undefined); setSaying(t("settings.sessions.saving"));
    try {
      const v = await api.setSessionPolicy(built.body);
      setSaved(v); setDraft(draftOf(v));
      setNote({ ok: true, text: t("settings.sessions.saved") });
    } catch (e) {
      if (e instanceof SignedOutError) { onSignedOut(); return; }
      const text = sessionSaveError(e);
      if (text !== undefined) {
        const field = e instanceof ApiError ? e.extra?.policyField : undefined;
        setNote({ ok: false, text, ...(field ? { field } : {}) });
        const id = field ? inputOf(field) : undefined; if (id) focusLater(id);
      }
    } finally { busyRef.current = false; setBusy(false); setSaying(""); }
  };

  if (saved === undefined && !loadFailed) return null;
  const used = new Set(draft?.overrides.map((o) => o.source) ?? []);
  const free = sources.filter((s) => !used.has(s));
  const addSource = adding && free.includes(adding) ? adding : free[0] ?? "";
  const shownField = badField;
  const describe = (field: string, extra?: string) =>
    [extra ?? "", shownField === field ? ids.note : ""].filter(Boolean).join(" ") || undefined;

  const durInputs = (field: string, value: Dur, onChange: (d: Dur) => void, what: string, testid: string, placeholder?: string, extraDesc?: string) => {
    const id = inputOf(field) ?? ids.field(field);
    return (
      <span className="session-dur">
        <input id={id} type="text" inputMode="numeric" size={4} className="session-dur-n" data-testid={testid} value={value.n}
          aria-label={what} aria-invalid={shownField === field || undefined} aria-describedby={describe(field, extraDesc)}
          {...(placeholder ? { placeholder } : {})} onChange={(e) => onChange({ ...value, n: e.currentTarget.value })} />
        <select data-testid={`${testid}-unit`} value={value.unit} aria-label={tr("settings.sessions.unitOf", { what })}
          onChange={(e) => onChange({ ...value, unit: e.currentTarget.value as Unit })}>
          {UNITS.map((u) => <option key={u} value={u}>{tr(u === "d" ? "settings.sessions.unit.d" : u === "h" ? "settings.sessions.unit.h" : "settings.sessions.unit.min")}</option>)}
        </select>
      </span>
    );
  };

  return (
    <section data-testid="session-policy" aria-labelledby={ids.heading}>
      <h2 id={ids.heading}>{tr("settings.sessions.heading")}</h2>
      <p className="admin-sub">{tr("settings.sessions.lead")}</p>
      <p className="admin-sub" id={ids.lan} data-testid="session-policy-lan-note">{tr("settings.sessions.lanNote", { idle: durText(LAN_CLAMP.idleMs), max: durText(LAN_CLAMP.maxMs) })}</p>
      {note ? <p className={note.ok ? "admin-ok" : "error"} role={note.ok ? "status" : "alert"} id={ids.note} data-testid={loadFailed ? "session-policy-load-error" : "session-policy-note"}>{note.text}</p> : null}
      <p className="sr-only" role="status" data-testid="session-policy-said">{saying}</p>
      {!saved || !draft ? (loadFailed ? null : <p role="status">{tr("common.loading")}</p>) : (<>
        <fieldset className="session-row">
          <legend>{tr("settings.sessions.workspace")}</legend>
          <div className="session-field">
            <span aria-hidden="true">{tr("settings.sessions.idle")}</span>
            {durInputs("workspace.idleMs", draft.idle, (v) => edit((d) => ({ ...d, idle: v })), tr("settings.sessions.idle"), "session-policy-idle")}
          </div>
          <div className="session-field">
            <span aria-hidden="true">{tr("settings.sessions.max")}</span>
            {durInputs("workspace.maxMs", draft.max, (v) => edit((d) => ({ ...d, max: v })), tr("settings.sessions.max"), "session-policy-max")}
          </div>
          <label className="sudo-label">
            <span className="sudo-text">{tr("settings.sessions.renew")}</span>
            <input type="checkbox" role="switch" className="switch" data-testid="session-policy-renew" checked={draft.renew}
              onChange={(e) => { const on = e.currentTarget.checked; edit((d) => ({ ...d, renew: on })); }} />
          </label>
          {lan && built?.ok ? <p className="admin-sub" data-testid="session-policy-lan-effective">{(() => {
            const c = lanClamped(effectiveSessionPolicy(built.body.workspace, undefined, saved.defaults));
            return tr("settings.sessions.lanHere", { idle: durText(c.idleMs), max: durText(c.maxMs) });
          })()}</p> : null}
        </fieldset>

        <h3>{tr("settings.sessions.overrides")}</h3>
        <p className="admin-sub">{tr("settings.sessions.overridesLead")}</p>
        {draft.overrides.length === 0 ? <p className="admin-sub" data-testid="session-policy-overrides-none">{tr("settings.sessions.overridesNone")}</p> : (
          <ul className="provider-list" data-testid="session-policy-overrides">
            {draft.overrides.map((o, i) => {
              const name = label(o.source);
              const effId = ids.field(`o-${o.source}-eff`);
              const body = built?.ok ? built.body : undefined;
              const eff = body ? effectiveSessionPolicy(body.workspace, body.overrides[i], saved.defaults) : undefined;
              const capped = eff && lan ? lanClamped(eff) : undefined;
              return (
                <li key={o.source} className="provider-row" data-testid={`session-policy-override-${o.source}`}>
                  <fieldset className="session-row">
                    <legend>{name}</legend>
                    <div className="session-field">
                      <span aria-hidden="true">{tr("settings.sessions.idle")}</span>
                      {durInputs(`overrides[${i}].idleMs`, o.idle, (v) => editOverride(i, (x) => ({ ...x, idle: v })), tr("settings.sessions.idleFor", { source: name }),
                        `session-policy-override-${o.source}-idle`, durOf(body?.workspace.idleMs ?? saved.workspace.idleMs).n, effId)}
                    </div>
                    <div className="session-field">
                      <span aria-hidden="true">{tr("settings.sessions.max")}</span>
                      {durInputs(`overrides[${i}].maxMs`, o.max, (v) => editOverride(i, (x) => ({ ...x, max: v })), tr("settings.sessions.maxFor", { source: name }),
                        `session-policy-override-${o.source}-max`, durOf(body?.workspace.maxMs ?? saved.workspace.maxMs).n, effId)}
                    </div>
                    <label className="session-field">
                      <span>{tr("settings.sessions.renew")}</span>
                      <select data-testid={`session-policy-override-${o.source}-renew`} value={o.renew} aria-describedby={effId}
                        onChange={(e) => { const r = e.currentTarget.value as Renew; editOverride(i, (x) => ({ ...x, renew: r })); }}>
                        <option value="same">{tr("settings.sessions.renewSame")}</option>
                        <option value="on">{tr("settings.sessions.renewOn")}</option>
                        <option value="off">{tr("settings.sessions.renewOff")}</option>
                      </select>
                    </label>
                    <p className="admin-sub" id={effId} data-testid={`session-policy-override-${o.source}-effective`}>{eff
                      ? tr(eff.renew ? "settings.sessions.effective" : "settings.sessions.effectiveNoRenew", { idle: durText(eff.idleMs), max: durText(eff.maxMs) })
                      : tr("settings.sessions.effectiveUnknown")}{capped ? ` ${tr("settings.sessions.effectiveLan", { idle: durText(capped.idleMs), max: durText(capped.maxMs) })}` : ""}</p>
                    <button type="button" data-testid={`session-policy-override-${o.source}-remove`}
                      aria-label={tr("settings.sessions.remove", { source: name })}
                      onClick={() => { edit((d) => ({ ...d, overrides: d.overrides.filter((_, j) => j !== i) })); focusLater(ids.add); }}>{tr("settings.sessions.removeShort")}</button>
                  </fieldset>
                </li>
              );
            })}
          </ul>
        )}
        {free.length > 0 && draft.overrides.length < SESSION_POLICY_LIMITS.overrides ? (
          <p className="session-add">
            <label htmlFor={ids.add}>{tr("settings.sessions.addFor")}</label>{" "}
            <select id={ids.add} data-testid="session-policy-add-source" value={addSource} onChange={(e) => setAdding(e.currentTarget.value)}>
              {free.map((s) => <option key={s} value={s}>{label(s)}</option>)}
            </select>{" "}
            <button type="button" data-testid="session-policy-add" onClick={() => {
              if (!addSource) return;
              const ws = built?.ok ? built.body.workspace : saved.workspace;
              edit((d) => ({ ...d, overrides: [...d.overrides, { source: addSource, idle: { n: "", unit: durOf(ws.idleMs).unit }, max: { n: "", unit: durOf(ws.maxMs).unit }, renew: "same" }] }));
              setAdding("");
              focusLater(ids.field(`o-${addSource}-idleMs`));
            }}>{tr("settings.sessions.add")}</button>
          </p>
        ) : null}

        {shorter ? <p className="error" id={ids.shorter} data-testid="session-policy-shorter">{tr("settings.sessions.shorter")}</p> : null}
        <p className="session-actions">
          <button type="button" className="primary" data-testid="session-policy-save" aria-disabled={busy || !dirty}
            aria-describedby={[shorter ? ids.shorter : "", note && !note.ok ? ids.note : ""].filter(Boolean).join(" ") || undefined}
            onClick={() => { if (dirty) void save(); }}>{tr("settings.sessions.save")}</button>{" "}
          {dirty ? <button type="button" data-testid="session-policy-reset"
            onClick={() => { setDraft(draftOf(saved)); setNote(undefined); }}>{tr("settings.sessions.reset")}</button> : null}
        </p>
      </>)}
    </section>
  );
}
