import { useEffect, useId, useState } from "react";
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
// [automapal-orcie-fe-4] #232: each agent's line was a <summary> with the Stop button inside it, a control inside a control
// (axe nested-interactive; a screen reader read the line and Stop as one). Now the line is a disclosure button (aria-expanded,
// aria-controls) for the call list, with Stop beside it, not in it. With no calls yet there is nothing to open, so the line
// is plain text. "Thinking…" pulses its colour between the muted and the body text, both readable, instead of fading to 35%.
export function ActivityRow({ working, tickMs = 1000, onStop }: {
  working: readonly WorkingAgent[]; tickMs?: number; onStop?: ((agentId: string) => Promise<void>) | undefined;
}) {
  const tr = useT();
  const ticking = working.some((w) => w.calls.some((c) => !c.done));
  const now = useNow(ticking, tickMs);
  const [stopping, setStopping] = useState<ReadonlySet<string>>(new Set());
  // Agents whose call list the owner has closed; a list starts open (D150).
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const uid = useId();
  const ids = working.map((w) => w.agentId).join("\n");
  // An agent that has left the row is no longer stopping, so a later turn of it gets a fresh Stop.
  useEffect(() => {
    const here = new Set(ids.split("\n"));
    const keep = (old: ReadonlySet<string>) => ([...old].every((id) => here.has(id)) ? old : new Set([...old].filter((id) => here.has(id))));
    setStopping(keep);
    setClosed(keep);
  }, [ids]);
  // #399 [automapal-orcie-fe-4]: a live region that mounts already holding its text is often not read (the region has to be in
  // the page before what it announces). The region stays mounted and empty while no agent works (App keeps this component
  // in the page), and the row goes in only after the first commit, so even a first turn is a change inside it.
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  if (working.length === 0 || !ready) return <div className="activity-live" data-testid="activity-live" aria-live="polite" />;
  function stop(agentId: string) {
    if (!onStop || stopping.has(agentId)) return;
    setStopping((old) => new Set(old).add(agentId));
    onStop(agentId).catch(() => setStopping((old) => { const next = new Set(old); next.delete(agentId); return next; }));
  }
  return (
    <div className="activity-live" data-testid="activity-live" aria-live="polite">
    <div className="activity" data-testid="activity-row">
      {working.map((w, i) => {
        const running = [...w.calls].reverse().find((c) => !c.done);
        const n = w.calls.length;
        const failed = w.calls.filter((c) => c.done && c.ok === false).length;
        const total = turnSoFar(w.calls, now);
        const open = !closed.has(w.agentId);
        const listId = `${uid}-calls-${i}`;
        const line = (
          <>
            {/* #390 [automapal-orcie-fe-3]: the line reads in order: who, what they are doing, then the count and the time. The
                dot is decorative here (the words beside it say the agent is at work), and a space keeps what it is doing and
                the count from running together ("thinking…2 tool calls"). */}
            <StatusDot status="working" decorative />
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
            {n > 0 ? " " : null}
            {n > 0 ? (
              <span className="count" data-testid="activity-turn" title={tr("activityRow.showCalls")}>
                {tr("activityRow.calls", { count: n })}{failed ? ` · ${tr("activityRow.failed", { count: failed })}` : ""}{total ? ` · ${total}` : ""}
              </span>
            ) : null}
          </>
        );
        return (
          <div key={w.agentId} className="activity-agent">
            <div className="activity-head">
              {n > 0 ? (
                <button type="button" className="activity-toggle" data-testid="activity-toggle" aria-expanded={open} aria-controls={listId}
                  onClick={() => setClosed((old) => { const next = new Set(old); if (open) next.add(w.agentId); else next.delete(w.agentId); return next; })}>
                  {line}
                </button>
              ) : <div className="activity-toggle">{line}</div>}
              {onStop ? (
                // #390: Stop names the agent it stops in both languages, and its name keeps the word shown ("Stopping… ada"). While
                // the stop is on its way it is aria-disabled, not disabled, so focus stays on it instead of dropping to the page.
                <button type="button" className="activity-stop" data-testid="activity-stop" aria-disabled={stopping.has(w.agentId) || undefined}
                  aria-label={tr("activityRow.stopAgent", { verb: stopping.has(w.agentId) ? tr("header.stopping") : tr("header.stop"), name: w.name })} onClick={() => stop(w.agentId)}>
                  {stopping.has(w.agentId) ? tr("header.stopping") : tr("header.stop")}
                </button>
              ) : null}
            </div>
            <div id={listId} hidden={!open}>
              {n > 0 ? (
                <ol className="activity-calls">
                  {w.calls.map((c, j) => {
                    // #390: each call's "Input and output" is described by its own line, so it says which call it opens.
                    const lineId = `${listId}-call-${j}`;
                    const detail = callDetailText(c, c.done && c.ok === false);
                    const took = c.done && c.endedAt ? duration(c.startedAt, c.endedAt) : "";
                    return (
                      <li key={c.id} data-testid="activity-call" className={c.done ? (c.ok === false ? "failed" : "done") : "running"}>
                        <span className="activity-call-line" id={lineId}>
                          <Icon name={activityToolIcon(c.tool)} />
                          <b className="activity-tool">{activityToolName(c.tool)}</b>
                          {detail ? <span className="call-detail"> {detail}</span> : null}
                          <span className="activity-call-state">
                            {c.done ? (c.ok === false ? ` · ${outcomeWords("failed", c.reason, c.exitCode, c.signal)}` : ` · ${tr("activityRow.done")}`) : ` · ${runningFor(c, now)}`}{took ? ` · ${took}` : ""}
                          </span>
                        </span>
                        {c.done ? <CallDetail id={c.id} tool={c.tool} hasDetail={c.hasDetail} tainted={c.tainted} describedBy={lineId} /> : null}
                      </li>
                    );
                  })}
                </ol>
              ) : null}
              {running ? <div className="activity-foot shimmer" data-testid="activity-elapsed">{runningFor(running, now)}</div> : null}
            </div>
          </div>
        );
      })}
    </div>
    </div>
  );
}
