import { useEffect, useState } from "react";
import { StatusDot } from "./Avatar";
import { callDetail, callDetailText } from "./toolText";
import { duration, outcomeWords } from "./ActivityFeed";
import { clock, span, turnSpan, useNow } from "./elapsed";
import { CallDetail } from "./CallDetail";
import type { ActivityCall } from "./stream-state";
import { Icon } from "./Icons";
import { activityToolIcon, activityToolName } from "./activityText";
import { t, useT } from "./i18n";

export interface WorkingAgent { readonly agentId: string; readonly name: string; readonly calls: readonly ActivityCall[] }

/** Where a live clock starts: when this page saw the call (immune to a server clock that differs), else the server's start. */
function since(c: ActivityCall): number { return c.seenAt ?? Date.parse(c.startedAt); }

/** "Deep diving for 1m 05s…" (the DSH transcript's working line); a start ahead of the page's clock reads as 0s, not nothing. */
function runningFor(c: ActivityCall, now: number): string {
  const s = since(c);
  return Number.isFinite(s) ? t("activityRow.deepDiving", { time: clock(Math.max(0, now - s)) }) : t("activityRow.running");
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

// Live activity above the composer, owner only (design §6): a transcript-style list of what each working agent is doing
// now — icon, readable tool name and its detail — with the running total for the turn. Summaries come from the server
// (tool name plus an allowed argument) and render as plain text. DSH-like: "Deep diving for 34s…" at the foot.
// #208: with onStop (the owner's view), each agent's line has its own Stop, which stops that agent only, without asking
// first. It reads "Stopping…" from the click until the agent leaves the row; if the stop fails it can be clicked again.
export function ActivityRow({ working, tickMs = 1000, onStop }: {
  working: readonly WorkingAgent[]; tickMs?: number; onStop?: ((agentId: string) => Promise<void>) | undefined;
}) {
  const tr = useT();
  const ticking = working.some((w) => w.calls.some((c) => !c.done));
  const now = useNow(ticking, tickMs);
  const [stopping, setStopping] = useState<ReadonlySet<string>>(new Set());
  const ids = working.map((w) => w.agentId).join("\n");
  // An agent that has left the row is no longer stopping, so a later turn of it gets a fresh Stop.
  useEffect(() => {
    const here = new Set(ids.split("\n"));
    setStopping((old) => ([...old].every((id) => here.has(id)) ? old : new Set([...old].filter((id) => here.has(id)))));
  }, [ids]);
  if (working.length === 0) return null;
  function stop(agentId: string) {
    if (!onStop || stopping.has(agentId)) return;
    setStopping((old) => new Set(old).add(agentId));
    onStop(agentId).catch(() => setStopping((old) => { const next = new Set(old); next.delete(agentId); return next; }));
  }
  return (
    <div className="activity" data-testid="activity-row" aria-live="polite">
      {working.map((w) => {
        const running = [...w.calls].reverse().find((c) => !c.done);
        const n = w.calls.length;
        const failed = w.calls.filter((c) => c.done && c.ok === false).length;
        const total = turnSoFar(w.calls, now);
        return (
          <details key={w.agentId} className="activity-agent" open>
            <summary>
              <StatusDot status="working" />
              <span className="who">{w.name}</span>{" "}
              <span className="what">
                {running ? (
                  <span className="activity-now">
                    <Icon name={activityToolIcon(running.tool)} />
                    <b className="activity-tool">{activityToolName(running.tool)}</b>
                    {callDetail(running.tool, running.summary) ? <span className="call-detail"> {callDetail(running.tool, running.summary)}</span> : null}
                  </span>
                ) : <span className="shimmer">{tr("activityRow.thinking")}</span>}
              </span>
              {n > 0 ? (
                <span className="count" data-testid="activity-turn" title={tr("activityRow.showCalls")}>
                  {tr("activityRow.calls", { count: n })}{failed ? ` · ${tr("activityRow.failed", { count: failed })}` : ""}{total ? ` · ${total}` : ""}
                </span>
              ) : null}
              {onStop ? (
                <button type="button" className="activity-stop" data-testid="activity-stop" disabled={stopping.has(w.agentId)}
                  aria-label={`${tr("header.stop")} ${w.name}`}
                  onClick={(e) => { e.preventDefault(); e.stopPropagation(); stop(w.agentId); }}>
                  {stopping.has(w.agentId) ? tr("header.stopping") : tr("header.stop")}
                </button>
              ) : null}
            </summary>
            {n > 0 ? (
              <ol className="activity-calls">
                {w.calls.map((c) => {
                  const detail = callDetailText(c, c.done && c.ok === false);
                  const took = c.done && c.endedAt ? duration(c.startedAt, c.endedAt) : "";
                  return (
                    <li key={c.id} data-testid="activity-call" className={c.done ? (c.ok === false ? "failed" : "done") : "running"}>
                      <span className="activity-call-line">
                        <Icon name={activityToolIcon(c.tool)} />
                        <b className="activity-tool">{activityToolName(c.tool)}</b>
                        {detail ? <span className="call-detail"> {detail}</span> : null}
                        <span className="activity-call-state">
                          {c.done ? (c.ok === false ? ` · ${outcomeWords("failed", c.reason, c.exitCode, c.signal)}` : ` · ${tr("activityRow.done")}`) : ` · ${runningFor(c, now)}`}{took ? ` · ${took}` : ""}
                        </span>
                      </span>
                      {c.done ? <CallDetail id={c.id} tool={c.tool} hasDetail={c.hasDetail} tainted={c.tainted} /> : null}
                    </li>
                  );
                })}
              </ol>
            ) : null}
            {running ? <div className="activity-foot shimmer" data-testid="activity-elapsed">{runningFor(running, now)}</div> : null}
          </details>
        );
      })}
    </div>
  );
}
