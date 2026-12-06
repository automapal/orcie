import { StatusDot } from "./Avatar";
import { callDetail } from "./toolText";
import { failedWords } from "./ActivityFeed";
import type { ActivityCall } from "./stream-state";

export interface WorkingAgent { readonly agentId: string; readonly name: string; readonly calls: readonly ActivityCall[] }

// Live activity above the composer, owner only (design §6): what each working agent is doing now.
// Summaries come from the server (tool name plus an allowed argument) and render as plain text.
export function ActivityRow({ working }: { working: readonly WorkingAgent[] }) {
  if (working.length === 0) return null;
  return (
    <div className="activity" data-testid="activity-row" aria-live="polite">
      {working.map((w) => {
        const running = [...w.calls].reverse().find((c) => !c.done);
        const n = w.calls.length;
        return (
          <details key={w.agentId} className="activity-agent">
            <summary>
              <StatusDot status="working" />
              <span className="who">{w.name}</span>{" "}
              <span className="what">
                {running ? <>is running <code>{running.tool}</code>{callDetail(running.tool, running.summary) ? <> {callDetail(running.tool, running.summary)}</> : null}</> : "is thinking…"}
              </span>
              {n > 0 ? <span className="count" title="Show each tool call">{n} {n === 1 ? "tool call" : "tool calls"}</span> : null}
            </summary>
            {n > 0 ? (
              <ol className="activity-calls">
                {w.calls.map((c) => (
                  <li key={c.id} data-testid="activity-call" className={c.done ? (c.ok === false ? "failed" : "done") : "running"}>
                    <code>{c.tool}</code>{callDetail(c.tool, c.summary) ? <span className="call-detail"> {callDetail(c.tool, c.summary)}</span> : null}{c.done ? (c.ok === false ? ` · ${failedWords(c.reason)}` : " · done") : " · running"}
                  </li>
                ))}
              </ol>
            ) : null}
          </details>
        );
      })}
    </div>
  );
}
