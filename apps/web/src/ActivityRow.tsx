import { StatusDot } from "./Avatar";
import { callDetail } from "./toolText";
import { duration, failedWords } from "./ActivityFeed";
import { clock, turnSpan, useNow } from "./elapsed";
import type { ActivityCall } from "./stream-state";

export interface WorkingAgent { readonly agentId: string; readonly name: string; readonly calls: readonly ActivityCall[] }

/** "running for 1m 05s" from the call's start; a server clock a little ahead of the page's reads as 0s, not nothing. */
function runningFor(startedAt: string, now: number): string {
  const t = Date.parse(startedAt);
  return Number.isFinite(t) ? `running for ${clock(Math.max(0, now - t))}` : "running";
}

// Live activity above the composer, owner only (design §6): what each working agent is doing now, how long the
// current call has been running, and a running total for the turn. Summaries come from the server (tool name plus
// an allowed argument) and render as plain text.
export function ActivityRow({ working, tickMs = 1000 }: { working: readonly WorkingAgent[]; tickMs?: number }) {
  const ticking = working.some((w) => w.calls.some((c) => !c.done));
  const now = useNow(ticking, tickMs);
  if (working.length === 0) return null;
  return (
    <div className="activity" data-testid="activity-row" aria-live="polite">
      {working.map((w) => {
        const running = [...w.calls].reverse().find((c) => !c.done);
        const n = w.calls.length;
        const failed = w.calls.filter((c) => c.done && c.ok === false).length;
        const total = turnSpan(w.calls.map((c) => ({ startedAt: c.startedAt, endedAt: c.done ? c.endedAt ?? c.startedAt : undefined })), now);
        return (
          <details key={w.agentId} className="activity-agent">
            <summary>
              <StatusDot status="working" />
              <span className="who">{w.name}</span>{" "}
              <span className="what">
                {running ? <>is running <code>{running.tool}</code>{callDetail(running.tool, running.summary) ? <> {callDetail(running.tool, running.summary)}</> : null}</> : <span className="shimmer">is thinking…</span>}
              </span>
              {running ? <span className="elapsed shimmer" data-testid="activity-elapsed">{runningFor(running.startedAt, now)}</span> : null}
              {n > 0 ? (
                <span className="count" data-testid="activity-turn" title="Show each tool call">
                  {n} {n === 1 ? "tool call" : "tool calls"}{failed ? ` · ${failed} failed` : ""}{total ? ` · ${total}` : ""}
                </span>
              ) : null}
            </summary>
            {n > 0 ? (
              <ol className="activity-calls">
                {w.calls.map((c) => {
                  const took = c.done && c.endedAt ? duration(c.startedAt, c.endedAt) : "";
                  return (
                    <li key={c.id} data-testid="activity-call" className={c.done ? (c.ok === false ? "failed" : "done") : "running"}>
                      <code>{c.tool}</code>{callDetail(c.tool, c.summary) ? <span className="call-detail"> {callDetail(c.tool, c.summary)}</span> : null}
                      {c.done ? (c.ok === false ? ` · ${failedWords(c.reason)}` : " · done") : ` · ${runningFor(c.startedAt, now)}`}{took ? ` · ${took}` : ""}
                    </li>
                  );
                })}
              </ol>
            ) : null}
          </details>
        );
      })}
    </div>
  );
}
