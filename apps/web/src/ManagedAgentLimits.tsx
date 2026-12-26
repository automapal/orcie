// #1329 [automapal-orcie-fe-2]: D125, a member who manages an agent reads its daily limits, today's usage and its autonomy, and may
// only lower them (the lead's call). A higher limit, a blank box whose default is above the current limit, and a higher autonomy
// level are not offered; the server's 403 only_lower for a raise that slips through is said in the page's words. A member who
// cannot post, or whose change the server refused with 403 cannot_send, sees it all read-only. No pause or resume here: that is
// the owner's (#1320). Every word comes from the catalogs.
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ApiError, SignedOutError, type Api } from "./api";
import { AGENT_LIMIT_BOUNDS, AGENT_LIMIT_DEFAULTS, type AgentLimitsView, type AutonomyLevel } from "./contract";
import { isCannotSend } from "./ProfileHistory";
import { limitsErrorText } from "./LimitsDialog";
import { t as tKey, useT } from "./i18n";

const LEVELS: readonly AutonomyLevel[] = ["off", "supervised", "autonomous"];
const LEVEL_KEY = { off: "agent.autonomy.off", supervised: "agent.autonomy.sup", autonomous: "agent.autonomy.auto" } as const;
const num = (n: number) => n.toLocaleString("en-US");

/** The server refused a manager's raise (403 only_lower). */
export function isOnlyLower(e: unknown): boolean {
  return e instanceof ApiError && e.status === 403 && e.code === "only_lower";
}
/** A refused manager change, in the page's own words. */
export function managedLimitsErrorText(e: unknown, what: "limits" | "autonomy"): string {
  if (isOnlyLower(e)) return tKey("managed.limits.err.onlyLower");
  if (what === "autonomy") return e instanceof ApiError && (e.status === 403 || e.status === 401 || e.status === 404) ? limitsErrorText(e) : tKey("agent.autonomy.failed");
  return limitsErrorText(e);
}

/** "" is the default (null); anything else must be a whole number. */
function parse(s: string): number | null | "bad" {
  const x = s.trim().replace(/[,_ ]/g, "");
  if (x === "") return null;
  if (!/^[0-9]{1,12}$/.test(x)) return "bad";
  return Number(x);
}
/** Whether a typed limit is allowed to a manager: inside the bounds, and its effective value (blank is the default) not above now. */
export function lowerOnly(typed: string, current: number, kind: "tokens" | "actions"): "ok" | "bad" | "raise" {
  const p = parse(typed);
  if (p === "bad") return "bad";
  const b = AGENT_LIMIT_BOUNDS;
  if (p !== null && (kind === "tokens" ? p < b.tokensMin || p > b.tokensMax : p < b.actionsMin || p > b.actionsMax)) return "bad";
  const effective = p ?? (kind === "tokens" ? AGENT_LIMIT_DEFAULTS.dailyTokens : AGENT_LIMIT_DEFAULTS.dailyActions);
  return effective > current ? "raise" : "ok";
}

export function ManagedAgentLimits({ api, agentId, name, readOnly = false, onSignedOut }: {
  api: Api; agentId: string; name: string;
  /** The member cannot post (canSend false): nothing is offered, the page says why. */
  readOnly?: boolean;
  onSignedOut: () => void;
}) {
  const tr = useT();
  const uid = useId();
  const ids = { title: `${uid}-title`, tok: `${uid}-tok`, tokHint: `${uid}-tok-hint`, act: `${uid}-act`, actHint: `${uid}-act-hint`, why: `${uid}-why`, error: `${uid}-error`, level: `${uid}-level`, levelHint: `${uid}-level-hint` };
  const [v, setV] = useState<AgentLimitsView | null | undefined>(null); // null loading; undefined failed
  const [tokens, setTokens] = useState(""), [actions, setActions] = useState("");
  const [level, setLevel] = useState<AutonomyLevel>("off");
  const [busy, setBusy] = useState<"limits" | "autonomy" | undefined>(undefined);
  const busyRef = useRef(false);
  const [error, setError] = useState<{ text: string; for: "limits" | "autonomy" } | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [refusedSend, setRefusedSend] = useState(false);
  const viewOnly = readOnly || refusedSend;
  const signedOut = useRef(onSignedOut); signedOut.current = onSignedOut;
  const focusNext = useRef<"note" | "error" | "readonly" | undefined>(undefined);
  const noteEl = useRef<HTMLParagraphElement>(null), errorEl = useRef<HTMLParagraphElement>(null), roEl = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (focusNext.current === undefined || busy !== undefined) return;
    const el = focusNext.current === "note" ? noteEl.current : focusNext.current === "error" ? errorEl.current : roEl.current;
    if (el) { focusNext.current = undefined; el.focus(); }
  });
  const show = (x: AgentLimitsView) => {
    setV(x); setLevel(x.autonomy);
    setTokens(x.dailyTokens === null ? "" : String(x.dailyTokens)); setActions(x.dailyActions === null ? "" : String(x.dailyActions));
  };
  const load = useCallback(async () => {
    setV(null);
    try { show(await api.agentLimits(agentId)); }
    catch (e) { if (e instanceof SignedOutError) { signedOut.current(); return; } setV(undefined); }
  }, [api, agentId]);
  useEffect(() => { void load(); }, [load]);

  async function run(what: "limits" | "autonomy", f: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(what); setError(undefined); setNotice(undefined);
    try { await f(); focusNext.current = "note"; }
    catch (e) {
      if (e instanceof SignedOutError) { signedOut.current(); return; }
      if (isCannotSend(e)) { setRefusedSend(true); focusNext.current = "readonly"; return; }
      setError({ text: managedLimitsErrorText(e, what), for: what }); focusNext.current = "error";
      // A raise the server refused: show what it holds now, so the boxes never claim a value that was not saved.
      if (isOnlyLower(e)) { try { const x = await api.agentLimits(agentId); setV(x); setLevel(x.autonomy); } catch { /* the refusal is already said */ } }
    } finally { busyRef.current = false; setBusy(undefined); }
  }

  const tState = v ? lowerOnly(tokens, v.effectiveDailyTokens, "tokens") : "ok";
  const aState = v ? lowerOnly(actions, v.effectiveDailyActions, "actions") : "ok";
  const tk = parse(tokens), ac = parse(actions);
  const change: { dailyTokens?: number | null; dailyActions?: number | null } = v && tState === "ok" && aState === "ok" ? {
    ...(tk !== v.dailyTokens ? { dailyTokens: tk as number | null } : {}),
    ...(ac !== v.dailyActions ? { dailyActions: ac as number | null } : {}),
  } : {};
  const changed = Object.keys(change).length > 0;
  const why = tState === "raise" || aState === "raise" ? tr("managed.limits.why.raise") : tState === "bad" || aState === "bad" ? tr("limits.invalid") : undefined;
  function saveLimits(e: FormEvent) {
    e.preventDefault();
    if (!v || !changed || viewOnly) return;
    void run("limits", async () => { show(await api.setAgentLimits(agentId, change)); setNotice(tr("limits.saved")); });
  }
  function saveAutonomy() {
    if (!v || level === v.autonomy || viewOnly) return;
    const to = level;
    void run("autonomy", async () => { await api.setAutonomy(agentId, to); setV((cur) => (cur ? { ...cur, autonomy: to } : cur)); setNotice(tr("managed.autonomy.saved", { level: tr(LEVEL_KEY[to]) })); });
  }
  const levels = v ? LEVELS.slice(0, LEVELS.indexOf(v.autonomy) + 1) : [];
  const describe = (...xs: (string | false | undefined)[]) => xs.filter(Boolean).join(" ") || undefined;

  return (
    <section className="self-edit-panel" data-testid="managed-limits" aria-labelledby={ids.title} aria-busy={busy !== undefined || undefined}>
      <h2 className="form-section" id={ids.title}>{tr("managed.limits.title")}</h2>
      <p className="hint">{tr("managed.limits.lead", { name })}</p>
      {viewOnly ? <p className="notice" role="status" data-testid="managed-limits-readonly" ref={roEl} tabIndex={-1}>{tr("managed.limits.readOnly", { name })}</p> : null}
      {notice && !viewOnly ? <p className="notice" role="status" data-testid="managed-limits-note" ref={noteEl} tabIndex={-1}>{notice}</p> : null}
      {error && !viewOnly ? <p className="error" role="alert" id={ids.error} data-testid="managed-limits-error" ref={errorEl} tabIndex={-1}>{error.text}</p> : null}
      {v === null ? <p className="hint" role="status" data-testid="managed-limits-loading">{tr("limits.reading")}</p>
        : v === undefined ? <p className="error" role="alert" data-testid="managed-limits-load-error"><span id={`${ids.title}-failed`}>{tr("managed.limits.failed")}</span>{" "}
          <button type="button" className="link" data-testid="managed-limits-retry" aria-describedby={`${ids.title}-failed`} onClick={() => void load()}>{tr("common.retry")}</button></p>
        : (<>
          {v.limitsOff ? <p className="hint" data-testid="managed-limits-usage-off">{tr("limits.usageOff", { tokens: num(v.usedTokens), actions: num(v.usedActions) })}</p> : (
            <form className="self-edit-sub" data-testid="managed-limits-form" onSubmit={saveLimits}>
              <div className="lim-usage">
                <span>{tr("limits.tokensToday", { used: num(v.usedTokens), max: num(v.effectiveDailyTokens) })}</span>
                <progress data-testid="managed-limits-tokens-bar" max={v.effectiveDailyTokens} value={Math.min(v.usedTokens, v.effectiveDailyTokens)} aria-label={tr("limits.tokensBar")}
                  aria-valuetext={tr("limits.tokensToday", { used: num(v.usedTokens), max: num(v.effectiveDailyTokens) })} />
                <span>{tr("limits.actionsToday", { used: num(v.usedActions), max: num(v.effectiveDailyActions) })}</span>
                <progress data-testid="managed-limits-actions-bar" max={v.effectiveDailyActions} value={Math.min(v.usedActions, v.effectiveDailyActions)} aria-label={tr("limits.actionsBar")}
                  aria-valuetext={tr("limits.actionsToday", { used: num(v.usedActions), max: num(v.effectiveDailyActions) })} />
              </div>
              <div className="profile-field">
                <span className="label-row"><label htmlFor={ids.tok}>{tr("limits.tokens")}</label></span>
                <input id={ids.tok} className="res-num lim-num" inputMode="numeric" data-testid="managed-limits-tokens" value={tokens} readOnly={viewOnly}
                  placeholder={tr("limits.default", { n: num(AGENT_LIMIT_DEFAULTS.dailyTokens) })} aria-invalid={tState !== "ok" || undefined}
                  aria-describedby={describe(tState !== "ok" && why ? ids.why : undefined, ids.tokHint)} onChange={(e) => setTokens(e.target.value)} />
                <span className="hint" id={ids.tokHint}>{tr("managed.limits.max", { n: num(v.effectiveDailyTokens) })}</span>
              </div>
              <div className="profile-field">
                <span className="label-row"><label htmlFor={ids.act}>{tr("limits.actions")}</label></span>
                <input id={ids.act} className="res-num lim-num" inputMode="numeric" data-testid="managed-limits-actions" value={actions} readOnly={viewOnly}
                  placeholder={tr("limits.default", { n: num(AGENT_LIMIT_DEFAULTS.dailyActions) })} aria-invalid={aState !== "ok" || undefined}
                  aria-describedby={describe(aState !== "ok" && why ? ids.why : undefined, ids.actHint)} onChange={(e) => setActions(e.target.value)} />
                <span className="hint" id={ids.actHint}>{tr("managed.limits.max", { n: num(v.effectiveDailyActions) })}</span>
              </div>
              {why && !viewOnly ? <p className="error" id={ids.why} data-testid="managed-limits-why">{why}</p> : null}
              {viewOnly ? null : <div className="row self-edit-actions">
                <button type="submit" className="primary" data-testid="managed-limits-save" disabled={!changed} aria-disabled={busy !== undefined || undefined}
                  aria-describedby={describe(why ? ids.why : undefined, error?.for === "limits" ? ids.error : undefined)}>{tr(busy === "limits" ? "limits.saving" : "limits.save")}</button>
              </div>}
            </form>
          )}
          <div className="self-edit-sub" data-testid="managed-autonomy">
            <div className="profile-field">
              <span className="label-row"><label htmlFor={ids.level}>{tr("agent.autonomy")}</label></span>
              <select id={ids.level} data-testid="managed-autonomy-level" value={level} disabled={viewOnly} aria-describedby={ids.levelHint}
                onChange={(e) => setLevel(e.target.value as AutonomyLevel)}>
                {levels.map((l) => <option key={l} value={l}>{tr(LEVEL_KEY[l])}</option>)}
              </select>
              <span className="hint" id={ids.levelHint}>{tr(v.autonomy === "off" ? "managed.autonomy.lowest" : "managed.autonomy.lead")}</span>
            </div>
            {viewOnly ? null : <div className="row self-edit-actions">
              <button type="button" data-testid="managed-autonomy-save" disabled={level === v.autonomy} aria-disabled={busy !== undefined || undefined}
                aria-describedby={error?.for === "autonomy" ? ids.error : undefined} onClick={saveAutonomy}>{tr(busy === "autonomy" ? "limits.saving" : "managed.autonomy.save")}</button>
            </div>}
          </div>
        </>)}
    </section>
  );
}
