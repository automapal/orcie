import { StatusDot } from "./Avatar";
import { callDetail } from "./toolText";
import { duration, failedWords } from "./ActivityFeed";
import { clock, span, turnSpan, useNow } from "./elapsed";
import { CallDetail } from "./CallDetail";
import type { ActivityCall } from "./stream-state";

export interface WorkingAgent { readonly agentId: string; readonly name: string; readonly calls: readonly ActivityCall[] }

/** Where a live clock starts: when this page saw the call (immune to a server clock that differs), else the server's start. */
function since(c: ActivityCall): number { return c.seenAt ?? Date.parse(c.startedAt); }

/** "running for 1m 05s"; a start a little ahead of the page's clock reads as 0s, not nothing. */
function runningFor(c: ActivityCall, now: number): string {
  const t = since(c);
  return Number.isFinite(t) ? `running for ${clock(Math.max(0, now - t))}` : "running";
}

/** The turn so far: while a call runs, from when the first call was seen until now (one clock); once all have ended, from
 * the first start to the last end (the server's clock throughout). */
function turnSoFar(calls: readonly ActivityCall[], now: number): string {
  if (calls.some((c) => !c.done)) {
    const t = Math.min(...calls.map(since).filter(Number.isFinite));
    return Number.isFinite(t) ? span(Math.max(0, now - t)) : "";
  }
  return turnSpan(calls.map((c) => ({ startedAt: c.startedAt, endedAt: c.endedAt ?? c.startedAt })), now);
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
        const total = turnSoFar(w.calls, now);
        return (
          <details key={w.agentId} className="activity-agent">
            <summary>
              <StatusDot status="working" />
              <span className="who">{w.name}</span>{" "}
              <span className="what">
                {running ? <>is running <code>{running.tool}</code>{callDetail(running.tool, running.summary) ? <> {callDetail(running.tool, running.summary)}</> : null}</> : <span className="shimmer">is thinking…</span>}
              </span>
              {running ? <span className="elapsed shimmer" data-testid="activity-elapsed">{runningFor(running, now)}</span> : null}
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
                      {c.done ? (c.ok === false ? ` · ${failedWords(c.reason)}` : " · done") : ` · ${runningFor(c, now)}`}{took ? ` · ${took}` : ""}
                      {c.done ? <CallDetail id={c.id} tool={c.tool} hasDetail={c.hasDetail} tainted={c.tainted} /> : null}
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
