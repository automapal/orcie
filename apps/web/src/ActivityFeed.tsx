// The owner's tool-call feed (web-ui-parity U11, activity half), from GET /api/activity: what each agent ran, where, how
// long it took, and how it ended. Only what the live activity view shows is stored (tool label, summary, times), so this
// page shows nothing more. Adapted under D38 from the earlier Orcie activity view: plain JSX and CSS classes only.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useFocusAfter } from "./focusAfter";
import { callDetailText } from "./toolText";
import { SignedOutError, type Api } from "./api";
import type { ActivityEntry, AuditEntry } from "./contract";
import { ago } from "./relativeTime";
import { CallDetail } from "./CallDetail";
import { orgOptions } from "./OrgTreeList";
import { t, useT, type TKey } from "./i18n";
import { formatDate, FULL } from "./i18n/dates";

const PAGE = 100;

export type CallState = "ok" | "failed" | "running" | "interrupted";

/**
 * How a call ended (backend, aace998): ok true worked; ok false failed or its turn was cut off (stop, pause, failure; the
 * feed can't tell these apart); no end yet is running if the agent is still working in that conversation, otherwise the
 * server restarted during it.
 */
export function callState(e: ActivityEntry, working: boolean): CallState {
  if (e.endedAt !== undefined) return e.ok === true ? "ok" : "failed";
  return working ? "running" : "interrupted";
}

const STATE_WORDS: Readonly<Record<CallState, TKey>> = {
  ok: "activity.state.ok", failed: "activity.state.failed", running: "activity.state.running", interrupted: "activity.state.interrupted",
};

/**
 * The page's own words for the server's fixed end codes on a failed call (#76: refused by the tool rules, or the tool
 * reported an error). Only the code is read, never server text; any other value, or none, keeps "failed or stopped".
 */
const REASON_WORDS: ReadonlyMap<unknown, TKey> = new Map<unknown, TKey>([
  ["refused", "activity.reason.refused"],
  ["error", "activity.reason.error"],
]);
export function failedWords(reason: unknown): string { return t(REASON_WORDS.get(reason) ?? STATE_WORDS.failed); }

/** The words for a call's state; a failed call says why when the server sent a known code. */
export function stateWords(st: CallState, reason: unknown): string { return st === "failed" ? failedWords(reason) : t(STATE_WORDS[st]); }

/**
 * D150: the words for how a call ended. A failed call whose tool reported its own end status says it the way dsh does — "exit
 * code 1", "signal SIGKILL" — instead of the generic reason; otherwise the state words (with the reason code when known).
 */
export function outcomeWords(st: CallState, reason: unknown, exitCode?: number, signal?: string): string {
  if (st === "failed" && exitCode !== undefined) return t("activity.exitCode", { code: exitCode });
  if (st === "failed" && signal !== undefined) return t("activity.signal", { signal });
  return stateWords(st, reason);
}

/** "0.4 s", "12 s", "3 min" — empty when there is no end. */
export function duration(startedAt: string, endedAt: string | undefined): string {
  if (!endedAt) return "";
  const ms = Date.parse(endedAt) - Date.parse(startedAt);
  if (!Number.isFinite(ms) || ms < 0) return "";
  if (ms < 100) return t("activity.took.tiny");
  if (ms < 10_000) return t("activity.took.s", { n: (ms / 1000).toFixed(1) });
  if (ms < 120_000) return t("activity.took.s", { n: Math.round(ms / 1000) });
  return t("activity.took.min", { n: Math.round(ms / 60_000) });
}

/**
 * Q110 #1007 2c [automapal-orcie-fe-3]: the model calls (the server's model.* audit rows, kind "model.call": method, path,
 * status and time, or "refused …") are listed under Tool calls too, as a second view of this tab. A call failed when it was
 * refused or its status is 400 or over; the words are the page's own, the row's detail is shown as the server wrote it.
 */
export const MODEL_KIND = "model.";
export type ModelState = "ok" | "failed";
export function modelState(detail: string): ModelState {
  if (/^refused\b/.test(detail)) return "failed";
  const m = /^[A-Z]+ \S+ (\d{3})\b/.exec(detail);
  return m && Number(m[1]) >= 400 ? "failed" : "ok";
}

export function ActivityFeed({ api, agents, conversationTitle, isWorking, onOpenConversation, onSignedOut }: {
  api: Api;
  agents: readonly { id: string; name: string; org?: { manager?: unknown } | undefined }[];
  conversationTitle: (id: string) => string | undefined;
  isWorking: (agentId: string, conversationId: string) => boolean;
  onOpenConversation: (id: string) => void;
  onSignedOut: () => void;
}) {
  const tr = useT();
  const [agentId, setAgentId] = useState("");
  const [show, setShow] = useState<"tools" | "models">("tools");
  const [entries, setEntries] = useState<ActivityEntry[]>([]);
  const [models, setModels] = useState<AuditEntry[]>([]);
  // The id Load older pages back from: the last row the server sent (a model page may be filtered down to fewer rows).
  const [cursor, setCursor] = useState<number | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  // #465 [automapal-orcie-fe-4]: after the agent filter changes, a polite status says how many calls the list now shows.
  const [countNote, setCountNote] = useState("");
  const filtered = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  const focusAfter = useFocusAfter(root);
  const errorId = useId();

  // [automapal-orcie-frontend] #216: Load older is disabled while it loads, so focus would fall to the page. After the page
  // arrives focus goes back to it, or to the list when there is nothing older left and the button is gone.
  // #196-style guard: only the newest read may fill the list, so switching the view while a page loads never mixes them.
  const seq = useRef(0);
  const load = useCallback(async (agent: string, view: "tools" | "models", before: number | undefined, refocus = false) => {
    const mine = ++seq.current;
    setLoading(true); setError(undefined);
    try {
      let n: number;
      if (view === "models") {
        // The audit read has no agent filter, so the agent pick is applied to each page here.
        const page = await api.audit({ limit: PAGE, kind: MODEL_KIND, ...(before !== undefined ? { before } : {}) });
        if (mine !== seq.current) return;
        const rows = agent ? page.filter((e) => e.agentId === agent) : page;
        setModels((old) => (before === undefined ? rows : [...old, ...rows.filter((e) => !old.some((o) => o.id === e.id))]));
        setCursor(page[page.length - 1]?.id);
        setMore(page.length === PAGE); n = rows.length;
      } else {
        const page = await api.activity({ limit: PAGE, ...(before !== undefined ? { before } : {}), ...(agent ? { agentId: agent } : {}) });
        if (mine !== seq.current) return;
        setEntries((old) => (before === undefined ? page : [...old, ...page.filter((e) => !old.some((o) => o.id === e.id))]));
        setCursor(page[page.length - 1]?.id);
        setMore(page.length === PAGE); n = page.length;
      }
      if (before === undefined && filtered.current) {
        setCountNote(n === 0 ? "" : t(n === PAGE ? "activity.countMore" : "activity.count", { count: n }));
      }
      if (refocus) focusAfter({ testid: n === PAGE ? "activity-more" : "activity-list" });
    } catch (e) {
      if (mine !== seq.current) return;
      if (e instanceof SignedOutError) { onSignedOut(); return; }
      setError(t("activity.loadError"));
      if (refocus) focusAfter({ testid: "activity-more" });
    } finally { if (mine === seq.current) setLoading(false); }
  }, [api, onSignedOut, focusAfter]);

  useEffect(() => { void load(agentId, show, undefined); }, [agentId, show, load]);
  const name = (id: string) => agents.find((a) => a.id === id)?.name ?? id;
  const shown = show === "models" ? models.length : entries.length;
  const empty = !loading && !error && shown === 0 && !more;

  return (
    <div className="activity-feed" data-testid="activity-feed" ref={root}>
      <p className="admin-note">{tr(show === "models" ? "activity.models.lead" : "activity.lead")}</p>
      <label className="plans-pick">{tr("activity.show")}{" "}
        <select data-testid="activity-show" value={show} onChange={(e) => { filtered.current = true; setCountNote(""); setShow(e.target.value === "models" ? "models" : "tools"); }}>
          <option value="tools">{tr("activity.show.tools")}</option>
          <option value="models">{tr("activity.show.models")}</option>
        </select>
      </label>{" "}
      <label className="plans-pick">{tr("activity.agent")}{" "}
        <select data-testid="activity-agent" value={agentId} onChange={(e) => { filtered.current = true; setCountNote(""); setAgentId(e.target.value); }}>
          <option value="">{tr("activity.allAgents")}</option>
          {orgOptions(agents).map((o) => <option key={o.agent.id} value={o.agent.id}>{o.label}</option>)}
        </select>
      </label>
      {error ? <p className="error" role="alert" id={errorId} data-testid="activity-error">{error}</p> : null}
      {/* #453 [automapal-orcie-fe-4]: the empty and loading statuses are always in the page, so a screen reader is listening before
          their words come (a status put in with its words is often not read); the list says it is busy while a page loads. */}
      <p className={empty ? "admin-note" : "sr-only"} role="status" data-testid="activity-empty">{empty ? tr(show === "models" ? "activity.models.empty" : "activity.empty") : ""}</p>
      <p className="sr-only" role="status" data-testid="activity-count">{countNote}</p>
      <ol className="audit-list" data-testid="activity-list" aria-label={tr(show === "models" ? "activity.models.listLabel" : "activity.listLabel")} aria-busy={loading || undefined} tabIndex={-1}>
        {show === "models" ? models.map((e) => {
          const st = modelState(e.detail);
          return (
            <li key={e.id} className={st === "failed" ? "audit-row warn" : "audit-row"} data-testid="activity-model-row" data-state={st} data-kind={e.kind}>
              <time dateTime={e.at} title={formatDate(e.at, FULL)}>{ago(e.at)}<span className="sr-only"> ({formatDate(e.at, FULL)})</span></time>
              <span className="audit-what">
                <b>{tr("audit.kind.model.call")}</b>
                {e.agentId ? <span className="audit-agent"> · {name(e.agentId)}</span> : null}
                <small data-testid="activity-model-detail">{e.detail}</small>
              </span>
              <span className={`activity-state ${st}`} data-testid="activity-state">{tr(st === "ok" ? "activity.state.ok" : "activity.models.failed")}</span>
            </li>
          );
        }) : entries.map((e) => {
          const st = callState(e, isWorking(e.agentId, e.conversationId));
          const conv = conversationTitle(e.conversationId);
          const took = duration(e.startedAt, e.endedAt);
          const detail = callDetailText(e, st === "failed");
          return (
            <li key={e.id} className={st === "failed" || st === "interrupted" ? "audit-row warn" : "audit-row"} data-testid="activity-row" data-state={st} data-tool={e.tool}>
              <time dateTime={e.startedAt} title={formatDate(e.startedAt, FULL)}>{ago(e.startedAt)}<span className="sr-only" data-testid="activity-full-date"> ({formatDate(e.startedAt, FULL)})</span></time>
              <span className="audit-what">
                <b>{e.tool}</b>
                <span className="audit-agent"> · {name(e.agentId)}</span>
                {conv ? <> · <button type="button" className="gs-link" data-testid="activity-conversation" aria-label={tr("activity.openConversation", { title: conv })} onClick={() => onOpenConversation(e.conversationId)}>{conv}</button></> : null}
                {detail ? <small>{detail}</small> : null}
              </span>
              <span className={`activity-state ${st}`} data-testid="activity-state">{outcomeWords(st, e.reason, e.exitCode, e.signal)}{took ? ` · ${took}` : ""}</span>
              <CallDetail id={e.id} tool={e.tool} hasDetail={e.hasDetail} tainted={e.tainted} onSignedOut={onSignedOut} />
            </li>
          );
        })}
      </ol>
      {more ? (
        <button type="button" className="audit-more" data-testid="activity-more" disabled={loading} aria-describedby={error ? errorId : undefined} onClick={() => void load(agentId, show, cursor, true)}>
          {loading ? tr("common.loading") : tr("audit.loadOlder")}
        </button>
      ) : null}
      {/* #453: also says "Loading…" for Load older, whose own words change while it is disabled. */}
      <p className={loading && shown === 0 ? "admin-note" : "sr-only"} role="status" data-testid="activity-loading">{loading ? tr("common.loading") : ""}</p>
    </div>
  );
}
