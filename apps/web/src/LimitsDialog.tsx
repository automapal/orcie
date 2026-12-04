// Pause and daily limits (spec 06.2): pause or resume one agent, see today's usage, and set its daily token and action limits.
// Adapted under D38 from the earlier Orcie "Pause and daily limits" panel (usage bars, blank means the default, Pause this agent):
// plain JSX and CSS classes only.
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ApiError } from "./api";
import { AGENT_LIMIT_BOUNDS, AGENT_LIMIT_DEFAULTS, type AgentLimitsView } from "./contract";

export function limitsErrorText(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === "bad_limits") return "Limits must be whole numbers inside the range shown, or blank for the default.";
    if (e.status === 404) return "That agent was not found. It may have been laid off.";
    if (e.code === "2fa_required") return "Confirm with your two-factor code first.";
    if (e.status === 403 || e.status === 401) return "You are not allowed to do that.";
  }
  return "Could not save. Try again.";
}

const num = (n: number) => n.toLocaleString("en-US");
/** "" is the default (null); anything else must be a whole number. */
function parse(s: string): number | null | "bad" {
  const t = s.trim().replace(/[,_ ]/g, "");
  if (t === "") return null;
  if (!/^[0-9]{1,12}$/.test(t)) return "bad";
  return Number(t);
}

export function LimitsDialog({ name, load, onSave, onPause, onClose }: {
  name: string;
  load: () => Promise<AgentLimitsView>;
  onSave: (l: { dailyTokens?: number | null; dailyActions?: number | null }) => Promise<AgentLimitsView>;
  onPause: (on: boolean) => Promise<AgentLimitsView>;
  onClose: () => void;
}) {
  const [v, setV] = useState<AgentLimitsView | undefined>(undefined);
  const [loadError, setLoadError] = useState(false);
  const [tokens, setTokens] = useState("");
  const [actions, setActions] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [saved, setSaved] = useState<string | undefined>(undefined);
  const first = useRef<HTMLButtonElement>(null);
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
  const t = parse(tokens), a = parse(actions);
  const tOk = t !== "bad" && (t === null || (t >= b.tokensMin && t <= b.tokensMax));
  const aOk = a !== "bad" && (a === null || (a >= b.actionsMin && a <= b.actionsMax));
  const change: { dailyTokens?: number | null; dailyActions?: number | null } = v ? {
    ...(tOk && t !== v.dailyTokens ? { dailyTokens: t as number | null } : {}),
    ...(aOk && a !== v.dailyActions ? { dailyActions: a as number | null } : {}),
  } : {};
  const changed = Object.keys(change).length > 0;

  async function run(f: () => Promise<AgentLimitsView>, done: string) {
    setBusy(true); setError(undefined); setSaved(undefined);
    try { show(await f()); setSaved(done); } catch (e) { setError(limitsErrorText(e)); } finally { setBusy(false); }
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!tOk || !aOk || !changed || busy) return;
    void run(() => onSave(change), "Limits saved.");
  }
  const reset = v ? new Date(v.resetsAt).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" }) : "";

  return (
    <div className="modal-backdrop" data-testid="limits-dialog">
      <form className="modal res-modal" role="dialog" aria-modal="true" aria-labelledby="lim-title" onSubmit={submit}>
        <h2 id="lim-title">Pause and daily limits: {name}</h2>
        {loadError ? <p className="error" role="alert" data-testid="limits-load-error">The limits could not be read. Close this and try again.</p> : null}
        {!v && !loadError ? <p className="admin-note">Reading…</p> : null}
        {v ? (
          <>
            <p className="admin-note" data-testid="limits-state">
              {v.paused ? `${name} is paused. Nothing wakes it until you resume it; its messages wait, unread.`
                : v.overLimit ? `${name} reached its daily ${v.overLimit === "tokens" ? "token" : "action"} limit and is stopped until ${reset}, or until you raise the limit.`
                : `${name} is working normally. Limits reset at ${reset} (00:00 UTC).`}
            </p>
            <div className="lim-usage">
              <span>Tokens today: {num(v.usedTokens)} of {num(v.effectiveDailyTokens)}</span>
              <progress data-testid="limits-tokens-bar" max={v.effectiveDailyTokens} value={Math.min(v.usedTokens, v.effectiveDailyTokens)} aria-label="Tokens used today" />
              <span>Actions today: {num(v.usedActions)} of {num(v.effectiveDailyActions)}</span>
              <progress data-testid="limits-actions-bar" max={v.effectiveDailyActions} value={Math.min(v.usedActions, v.effectiveDailyActions)} aria-label="Actions used today" />
            </div>
            <label className="res-row">
              <span className="res-label">Daily token limit <span className="res-range">blank for the default, {num(b.tokensMin)} to {num(b.tokensMax)}</span></span>
              <input className="res-num lim-num" inputMode="numeric" data-testid="limits-tokens" value={tokens} placeholder={`Default ${num(AGENT_LIMIT_DEFAULTS.dailyTokens)}`}
                onChange={(e) => setTokens(e.target.value)} disabled={busy} aria-invalid={!tOk} />
            </label>
            <label className="res-row">
              <span className="res-label">Daily action limit (tool calls) <span className="res-range">blank for the default, {num(b.actionsMin)} to {num(b.actionsMax)}</span></span>
              <input className="res-num lim-num" inputMode="numeric" data-testid="limits-actions" value={actions} placeholder={`Default ${num(AGENT_LIMIT_DEFAULTS.dailyActions)}`}
                onChange={(e) => setActions(e.target.value)} disabled={busy} aria-invalid={!aOk} />
            </label>
            <p className="res-note">The token check happens when a turn starts, so one turn can go over; the action limit is checked at every tool call and is the reliable one.</p>
            {!tOk || !aOk ? <p className="error" data-testid="limits-invalid">Use whole numbers inside the ranges shown, or leave a box blank.</p> : null}
          </>
        ) : null}
        {error ? <p className="error" role="alert" data-testid="limits-error">{error}</p> : null}
        {saved && !error ? <p className="admin-note" role="status" data-testid="limits-saved">{saved}</p> : null}
        <div className="modal-actions lim-actions">
          {v ? (
            <button ref={first} type="button" className={v.paused ? "" : "danger"} data-testid="limits-pause" disabled={busy}
              onClick={() => void run(() => onPause(!v.paused), v.paused ? `${name} resumed.` : `${name} paused.`)}>{v.paused ? "Resume this agent" : "Pause this agent"}</button>
          ) : null}
          <span className="lim-spacer" />
          <button type="button" data-testid="limits-close" onClick={onClose} disabled={busy}>Close</button>
          <button type="submit" className="primary" data-testid="limits-save" disabled={!v || !tOk || !aOk || !changed || busy}>{busy ? "Saving…" : "Save limits"}</button>
        </div>
      </form>
    </div>
  );
}
