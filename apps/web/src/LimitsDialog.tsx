// Pause and daily limits (spec 06.2): pause or resume one agent, see today's usage, and set its daily token and action limits.
// Adapted under D38 from the earlier Orcie "Pause and daily limits" panel (usage bars, blank means the default, Pause this agent):
// plain JSX and CSS classes only.
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { ApiError } from "./api";
import { AGENT_LIMIT_BOUNDS, AGENT_LIMIT_DEFAULTS, type AgentLimitsView } from "./contract";
import { forbiddenText } from "./notEncrypted";
import { t, useT } from "./i18n";
import { formatDate } from "./i18n/dates";
import { trapTab, useReturnFocus, type ReturnFocusTo } from "./modalFocus";
import { focusedTestid, useFocusAfter } from "./focusAfter";

export function limitsErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "bad_limits") return t("limits.err.bad");
    if (e.status === 404) return t("limits.err.notFound");
    if (e.status === 403 || e.status === 401) return forbiddenText(e);
  }
  return t("limits.err.save");
}

const num = (n: number) => n.toLocaleString("en-US");
/** "" is the default (null); anything else must be a whole number. */
function parse(s: string): number | null | "bad" {
  const t = s.trim().replace(/[,_ ]/g, "");
  if (t === "") return null;
  if (!/^[0-9]{1,12}$/.test(t)) return "bad";
  return Number(t);
}

export function LimitsDialog({ name, load, onSave, onPause, onClose, returnFocusTo }: {
  name: string;
  /** Put focus here when it closes and the control that opened it is gone (the agent menu's item). */
  returnFocusTo?: ReturnFocusTo | undefined;
  load: () => Promise<AgentLimitsView>;
  onSave: (l: { dailyTokens?: number | null; dailyActions?: number | null }) => Promise<AgentLimitsView>;
  onPause: (on: boolean) => Promise<AgentLimitsView>;
  onClose: () => void;
}) {
  const tr = useT();
  useReturnFocus({ fallback: () => returnFocusTo?.current });
  const [v, setV] = useState<AgentLimitsView | undefined>(undefined);
  const [loadError, setLoadError] = useState(false);
  const [tokens, setTokens] = useState("");
  const [actions, setActions] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [saved, setSaved] = useState<string | undefined>(undefined);
  const first = useRef<HTMLButtonElement>(null);
  // #295 [automapal-orcie-fe-3]: every control is disabled while Pause or Save runs, so focus goes back to the one used.
  const focusAfter = useFocusAfter();
  // #443 [automapal-orcie-fe-4]: ids of its own (two open dialogs, or a stale one closing, no longer share "lim-title"); a ref so a
  // second Enter or click before the re-render can't send twice; a refusal describes the button that was used (Pause or Save),
  // and the saved line is a status region that is there from the start, so a screen reader hears it when it fills.
  const uid = useId();
  const titleId = `${uid}-title`, invalidId = `${uid}-invalid`, errorId = `${uid}-error`;
  // #455 [automapal-orcie-fe-4]: each limit is named by its label only; its range (and the invalid line, first) describe it.
  const tokName = `${uid}-tok`, tokRange = `${uid}-tok-range`, actName = `${uid}-act`, actRange = `${uid}-act-range`;
  const described = (ok: boolean, range: string) => (ok ? range : `${invalidId} ${range}`);
  const busyRef = useRef(false);
  const [usedFor, setUsedFor] = useState<string | undefined>(undefined);
  const show = (x: AgentLimitsView) => { setV(x); setTokens(x.dailyTokens === null ? "" : String(x.dailyTokens)); setActions(x.dailyActions === null ? "" : String(x.dailyActions)); };
  useEffect(() => {
    let live = true;
    load().then((x) => { if (live) show(x); }, () => { if (live) setLoadError(true); });
    return () => { live = false; };
    // Read once when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { if (v) first.current?.focus(); }, [v !== undefined]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) onClose(); };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [busy, onClose]);

  const b = AGENT_LIMIT_BOUNDS;
  const tk = parse(tokens), a = parse(actions);
  const tOk = tk !== "bad" && (tk === null || (tk >= b.tokensMin && tk <= b.tokensMax));
  const aOk = a !== "bad" && (a === null || (a >= b.actionsMin && a <= b.actionsMax));
  const change: { dailyTokens?: number | null; dailyActions?: number | null } = v ? {
    ...(tOk && tk !== v.dailyTokens ? { dailyTokens: tk as number | null } : {}),
    ...(aOk && a !== v.dailyActions ? { dailyActions: a as number | null } : {}),
  } : {};
  const changed = Object.keys(change).length > 0;

  async function run(f: () => Promise<AgentLimitsView>, done: string) {
    if (busyRef.current) return;
    busyRef.current = true;
    const from = focusedTestid();
    let ok = false;
    setBusy(true); setError(undefined); setSaved(undefined); setUsedFor(from);
    try { show(await f()); setSaved(done); ok = true; } catch (e) { setError(limitsErrorText(e)); } finally { busyRef.current = false; setBusy(false); }
    // A saved change leaves Save disabled (nothing new to save): focus goes to the first limit instead.
    focusAfter({ testid: ok && from === "limits-save" ? "limits-tokens" : from ?? "limits-close" });
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!tOk || !aOk || !changed || busyRef.current) return;
    void run(() => onSave(change), tr("limits.saved"));
  }
  const reset = v ? formatDate(v.resetsAt, { weekday: "short", hour: "numeric", minute: "2-digit" }) : "";

  return (
    <div className="modal-backdrop" data-testid="limits-dialog">
      {/* A form may not take role="dialog": the dialog is the box, and the form inside it lays out as if it weren't there. */}
      <div className="modal res-modal" role="dialog" aria-modal="true" onKeyDown={trapTab} aria-labelledby={titleId} aria-busy={busy || undefined}>
      <form className="modal-form" onSubmit={submit}>
        <h2 id={titleId}>{tr("limits.title", { name })}</h2>
        {loadError ? <p className="error" role="alert" data-testid="limits-load-error">{tr("limits.loadError")}</p> : null}
        {!v && !loadError ? <p className="admin-note" role="status" data-testid="limits-reading">{tr("limits.reading")}</p> : null}
        {v ? (
          <>
            <p className="admin-note" data-testid="limits-state">
              {v.paused ? tr("limits.state.paused", { name })
                : v.limitsOff ? tr("limits.state.off", { name })
                : v.overLimit ? tr(v.overLimit === "tokens" ? "limits.state.overTokens" : "limits.state.overActions", { name, reset })
                : tr("limits.state.normal", { name, reset })}
            </p>
            {v.limitsOff ? (
              <p className="lim-usage" data-testid="limits-usage-off">{tr("limits.usageOff", { tokens: num(v.usedTokens), actions: num(v.usedActions) })}</p>
            ) : (<>
            <div className="lim-usage">
              <span>{tr("limits.tokensToday", { used: num(v.usedTokens), max: num(v.effectiveDailyTokens) })}</span>
              <progress data-testid="limits-tokens-bar" max={v.effectiveDailyTokens} value={Math.min(v.usedTokens, v.effectiveDailyTokens)} aria-label={tr("limits.tokensBar")}
                aria-valuetext={tr("limits.tokensToday", { used: num(v.usedTokens), max: num(v.effectiveDailyTokens) })} />
              <span>{tr("limits.actionsToday", { used: num(v.usedActions), max: num(v.effectiveDailyActions) })}</span>
              <progress data-testid="limits-actions-bar" max={v.effectiveDailyActions} value={Math.min(v.usedActions, v.effectiveDailyActions)} aria-label={tr("limits.actionsBar")}
                aria-valuetext={tr("limits.actionsToday", { used: num(v.usedActions), max: num(v.effectiveDailyActions) })} />
            </div>
            <label className="res-row">
              <span className="res-label"><span id={tokName}>{tr("limits.tokens")}</span> <span className="res-range" id={tokRange}>{tr("limits.range", { min: num(b.tokensMin), max: num(b.tokensMax) })}</span></span>
              <input className="res-num lim-num" inputMode="numeric" data-testid="limits-tokens" value={tokens} placeholder={tr("limits.default", { n: num(AGENT_LIMIT_DEFAULTS.dailyTokens) })}
                onChange={(e) => setTokens(e.target.value)} disabled={busy} aria-invalid={!tOk} aria-labelledby={tokName} aria-describedby={described(tOk, tokRange)} />
            </label>
            <label className="res-row">
              <span className="res-label"><span id={actName}>{tr("limits.actions")}</span> <span className="res-range" id={actRange}>{tr("limits.range", { min: num(b.actionsMin), max: num(b.actionsMax) })}</span></span>
              <input className="res-num lim-num" inputMode="numeric" data-testid="limits-actions" value={actions} placeholder={tr("limits.default", { n: num(AGENT_LIMIT_DEFAULTS.dailyActions) })}
                onChange={(e) => setActions(e.target.value)} disabled={busy} aria-invalid={!aOk} aria-labelledby={actName} aria-describedby={described(aOk, actRange)} />
            </label>
            <p className="res-note">{tr("limits.note")}</p>
            </>)}
            {!tOk || !aOk ? <p className="error" id={invalidId} data-testid="limits-invalid">{tr("limits.invalid")}</p> : null}
          </>
        ) : null}
        {error ? <p className="error" role="alert" id={errorId} data-testid="limits-error">{error}</p> : null}
        <div role="status" data-testid="limits-live">{saved && !error ? <p className="admin-note" data-testid="limits-saved">{saved}</p> : null}</div>
        <div className="modal-actions lim-actions">
          {v ? (
            <button ref={first} type="button" className={v.paused ? "" : "danger"} data-testid="limits-pause" disabled={busy} aria-describedby={error && usedFor === "limits-pause" ? errorId : undefined}
              onClick={() => void run(() => onPause(!v.paused), tr(v.paused ? "limits.resumed" : "limits.paused", { name }))}>{tr(v.paused ? "limits.resume" : "limits.pause")}</button>
          ) : null}
          <span className="lim-spacer" />
          <button type="button" data-testid="limits-close" onClick={onClose} disabled={busy}>{tr("limits.close")}</button>
          {v?.limitsOff ? null : <button type="submit" className="primary" data-testid="limits-save" disabled={!v || !tOk || !aOk || !changed || busy} aria-describedby={error && usedFor !== "limits-pause" ? errorId : undefined}>{tr(busy ? "limits.saving" : "limits.save")}</button>}
        </div>
      </form>
      </div>
    </div>
  );
}
