// Tool calls under an agent's reply (L3), as the earlier Orcie showed "2 tool calls" under each reply. Filled from
// GET /api/activity?conversationId (each call carries the seq of the reply its turn posted). Only the tool label and the
// summary are stored, never output, so that is all this shows. Plain JSX: summaries are agent-shaped text.
import type { ActivityEntry } from "./contract";
import { callDetailText } from "./toolText";
import { callState, duration, outcomeWords } from "./ActivityFeed";
import { Icon } from "./Icons";
import { activityToolIcon, activityToolName } from "./activityText";
import { turnSpan } from "./elapsed";
import { CallDetail } from "./CallDetail";
import { useT } from "./i18n";

/** Calls grouped by the reply they led to, oldest first within a reply. */
export function groupByReply(entries: readonly ActivityEntry[]): ReadonlyMap<number, readonly ActivityEntry[]> {
  const m = new Map<number, ActivityEntry[]>();
  for (const e of entries) {
    if (e.replySeq === undefined) continue;
    const list = m.get(e.replySeq) ?? [];
    list.push(e); m.set(e.replySeq, list);
  }
  for (const list of m.values()) list.sort((a, b) => a.id - b.id);
  return m;
}

export function ToolCalls({ calls }: { calls: readonly ActivityEntry[] }) {
  const tr = useT();
  if (calls.length === 0) return null;
  const failed = calls.filter((c) => c.endedAt !== undefined && c.ok !== true).length;
  // The turn's length from the first call's start to the last call's end; a call that never ended doesn't stretch it.
  const ended = calls.filter((c) => c.endedAt !== undefined);
  const total = ended.length ? turnSpan(ended, Date.now()) : "";
  return (
    <details className="post-calls" data-testid="tool-calls"
      onToggle={(ev) => { const d = ev.currentTarget; if (d.open) d.querySelector("ol")?.scrollIntoView?.({ block: "nearest" }); }}>
      <summary><Icon name="tool" /><span>{tr("toolCalls.count", { count: calls.length })}{failed ? ` · ${tr("toolCalls.failed", { count: failed })}` : ""}{total ? ` · ${total}` : ""}</span></summary>
      <ol>
        {calls.map((c) => {
          const st = callState(c, false);
          const took = duration(c.startedAt, c.endedAt);
          const detail = callDetailText(c, st === "failed");
          return (
            <li key={c.id} className={`post-call ${st}`} data-testid="tool-call" data-state={st}>
              <span className="post-call-line">
                <Icon name={activityToolIcon(c.tool)} />
                <b className="post-call-tool">{activityToolName(c.tool)}</b>
                {detail ? <span className="post-call-summary">{detail}</span> : null}
                <span className="post-call-state"><span className="post-call-what">{outcomeWords(st, c.reason, c.exitCode, c.signal)}</span>{took ? <span className="post-call-took">{` · ${took}`}</span> : null}</span>
              </span>
              <CallDetail id={c.id} tool={c.tool} hasDetail={c.hasDetail} tainted={c.tainted} />
            </li>
          );
        })}
      </ol>
    </details>
  );
}
