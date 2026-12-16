// The owner's tool-call feed (web-ui-parity U11, activity half), from GET /api/activity: what each agent ran, where, how
// long it took, and how it ended. Only what the live activity view shows is stored (tool label, summary, times), so this
// page shows nothing more. Adapted under D38 from the earlier Orcie activity view: plain JSX and CSS classes only.
import { useCallback, useEffect, useState } from "react";
import { callDetail } from "./toolText";
import { SignedOutError, type Api } from "./api";
import type { ActivityEntry } from "./contract";
import { ago } from "./relativeTime";
import { CallDetail } from "./CallDetail";
import { orgOptions } from "./OrgTreeList";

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

const STATE_WORDS: Readonly<Record<CallState, string>> = {
  ok: "worked", failed: "failed or stopped", running: "running", interrupted: "interrupted",
};

/**
 * The page's own words for the server's fixed end codes on a failed call (#76: refused by the tool rules, or the tool
 * reported an error). Only the code is read, never server text; any other value, or none, keeps "failed or stopped".
 */
const REASON_WORDS: ReadonlyMap<unknown, string> = new Map([
  ["refused", "refused: not allowed for this agent"],
  ["error", "failed: the tool reported an error"],
]);
export function failedWords(reason: unknown): string { return REASON_WORDS.get(reason) ?? STATE_WORDS.failed; }

/** The words for a call's state; a failed call says why when the server sent a known code. */
export function stateWords(st: CallState, reason: unknown): string { return st === "failed" ? failedWords(reason) : STATE_WORDS[st]; }

/** "0.4 s", "12 s", "3 min" — empty when there is no end. */
export function duration(startedAt: string, endedAt: string | undefined): string {
  if (!endedAt) return "";
  const ms = Date.parse(endedAt) - Date.parse(startedAt);
  if (!Number.isFinite(ms) || ms < 0) return "";
  if (ms < 100) return "under 0.1 s";
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)} s`;
  if (ms < 120_000) return `${Math.round(ms / 1000)} s`;
  return `${Math.round(ms / 60_000)} min`;
}

export function ActivityFeed({ api, agents, conversationTitle, isWorking, onOpenConversation, onSignedOut }: {
  api: Api;
  agents: readonly { id: string; name: string; org?: { manager?: unknown } | undefined }[];
  conversationTitle: (id: string) => string | undefined;
  isWorking: (agentId: string, conversationId: string) => boolean;
  onOpenConversation: (id: string) => void;
  onSignedOut: () => void;
}) {
  const [agentId, setAgentId] = useState("");
  const [entries, setEntries] = useState<ActivityEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  const load = useCallback(async (agent: string, before: number | undefined) => {
    setLoading(true); setError(undefined);
    try {
      const page = await api.activity({ limit: PAGE, ...(before !== undefined ? { before } : {}), ...(agent ? { agentId: agent } : {}) });
      setEntries((old) => (before === undefined ? page : [...old, ...page.filter((e) => !old.some((o) => o.id === e.id))]));
      setMore(page.length === PAGE);
    } catch (e) {
      if (e instanceof SignedOutError) { onSignedOut(); return; }
      setError("Could not load the tool calls. Try again.");
    } finally { setLoading(false); }
  }, [api, onSignedOut]);

  useEffect(() => { void load(agentId, undefined); }, [agentId, load]);
  const name = (id: string) => agents.find((a) => a.id === id)?.name ?? id;

  return (
    <div className="activity-feed" data-testid="activity-feed">
      <p className="admin-note">Every tool call an agent made, newest first: the tool, a short summary, how long it took and how it ended. Tool output is never kept. Calls are kept for 30 days.</p>
      <label className="plans-pick">Agent{" "}
        <select data-testid="activity-agent" value={agentId} onChange={(e) => setAgentId(e.target.value)}>
          <option value="">All agents</option>
          {orgOptions(agents).map((o) => <option key={o.agent.id} value={o.agent.id}>{o.label}</option>)}
        </select>
      </label>
      {error ? <p className="error" role="alert" data-testid="activity-error">{error}</p> : null}
      {!loading && !error && entries.length === 0 ? <p className="admin-note" data-testid="activity-empty">No tool calls recorded yet.</p> : null}
      <ol className="audit-list">
        {entries.map((e) => {
          const st = callState(e, isWorking(e.agentId, e.conversationId));
          const conv = conversationTitle(e.conversationId);
          const took = duration(e.startedAt, e.endedAt);
          return (
            <li key={e.id} className={st === "failed" || st === "interrupted" ? "audit-row warn" : "audit-row"} data-testid="activity-row" data-state={st} data-tool={e.tool}>
              <time dateTime={e.startedAt} title={new Date(e.startedAt).toLocaleString()}>{ago(e.startedAt)}</time>
              <span className="audit-what">
                <b>{e.tool}</b>
                <span className="audit-agent"> · {name(e.agentId)}</span>
                {conv ? <> · <button type="button" className="gs-link" data-testid="activity-conversation" onClick={() => onOpenConversation(e.conversationId)}>{conv}</button></> : null}
                {callDetail(e.tool, e.summary) ? <small>{callDetail(e.tool, e.summary)}</small> : null}
              </span>
              <span className={`activity-state ${st}`} data-testid="activity-state">{stateWords(st, e.reason)}{took ? ` · ${took}` : ""}</span>
              <CallDetail id={e.id} tool={e.tool} hasDetail={e.hasDetail} tainted={e.tainted} onSignedOut={onSignedOut} />
            </li>
          );
        })}
      </ol>
      {more ? (
        <button type="button" className="audit-more" data-testid="activity-more" disabled={loading} onClick={() => void load(agentId, entries[entries.length - 1]?.id)}>
          {loading ? "Loading…" : "Load older"}
        </button>
      ) : null}
      {loading && entries.length === 0 ? <p className="admin-note">Loading…</p> : null}
    </div>
  );
}
