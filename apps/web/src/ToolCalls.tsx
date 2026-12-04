// Tool calls under an agent's reply (L3), as the earlier Orcie showed "2 tool calls" under each reply. Filled from
// GET /api/activity?conversationId (each call carries the seq of the reply its turn posted). Only the tool label and the
// summary are stored, never output, so that is all this shows. Plain JSX: summaries are agent-shaped text.
import type { ActivityEntry } from "./contract";
import { callState, duration } from "./ActivityFeed";
import { Icon } from "./Icons";

const WORDS = { ok: "worked", failed: "failed or stopped", running: "running", interrupted: "interrupted" } as const;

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
  if (calls.length === 0) return null;
  const failed = calls.filter((c) => c.endedAt !== undefined && c.ok !== true).length;
  return (
    <details className="post-calls" data-testid="tool-calls"
      onToggle={(ev) => { const d = ev.currentTarget; if (d.open) d.querySelector("ol")?.scrollIntoView?.({ block: "nearest" }); }}>
      <summary><Icon name="tool" /><span>{calls.length} tool {calls.length === 1 ? "call" : "calls"}{failed ? ` · ${failed} failed or stopped` : ""}</span></summary>
      <ol>
        {calls.map((c) => {
          const st = callState(c, false);
          const took = duration(c.startedAt, c.endedAt);
          return (
            <li key={c.id} className={`post-call ${st}`} data-testid="tool-call" data-state={st}>
              <b className="post-call-tool">{c.tool}</b>
              {c.summary && c.summary !== c.tool ? <code className="post-call-summary">{c.summary}</code> : null}
              <span className="post-call-state">{WORDS[st]}{took ? ` · ${took}` : ""}</span>
            </li>
          );
        })}
      </ol>
    </details>
  );
}
