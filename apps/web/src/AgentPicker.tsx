import { useMemo, useState } from "react";
import { Avatar } from "./Avatar";
import { uiStatus } from "./status";
import { OrgTreeList, withPeople } from "./OrgTreeList";
import type { AgentStatus } from "./contract";
import { useT } from "./i18n";

export interface PickableAgent { readonly id: string; readonly name: string; readonly status: AgentStatus | string; readonly role?: string | undefined; readonly org?: { readonly manager?: unknown; readonly managerPerson?: unknown } | undefined }

/** Show a filter box once the list is longer than this. */
export const FILTER_FROM = 8;

/**
 * A checklist of agents (U2): a filter box once there are more than a few, and each agent's role in small text so generic
 * names can be told apart. Owner request (2026-12-16): in the org chart's order, reports indented under their manager with a
 * fold per manager; a ticked agent, and any match while filtering, always shows.
 */
export function AgentPicker({ agents, checked, onToggle, disabled = false, testId, idPrefix }: {
  agents: readonly PickableAgent[]; checked: (id: string) => boolean; onToggle: (id: string) => void;
  disabled?: boolean; testId: string; idPrefix: string;
}) {
  const tr = useT();
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const shown = useMemo(() => {
    const hit = needle ? agents.filter((a) => a.name.toLowerCase().includes(needle) || (a.role ?? "").toLowerCase().includes(needle)) : agents;
    return hit;
  }, [agents, needle]);
  const ticked = new Set(agents.filter((a) => checked(a.id)).map((a) => a.id));
  return (
    <div className="agent-picker">
      {agents.length > FILTER_FROM ? (
        <input className="picker-filter" data-testid={`${idPrefix}-filter`} type="search" placeholder={tr("picker.filter")} aria-label={tr("picker.filter")}
          value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" />
      ) : null}
      <OrgTreeList items={withPeople(shown)} scope={idPrefix} filtering={needle !== ""} keepOpen={ticked} renderItem={(it) => { if (it.kind !== "agent") return <span>{it.name}</span>; const a = it.agent; return (
        <label className="pop-row pick-agent">
          <input type="checkbox" data-testid={testId} aria-label={a.name} checked={checked(a.id)} disabled={disabled} onChange={() => onToggle(a.id)} />
          <Avatar name={a.name} size="sm" status={uiStatus(a.status)} />
          <span className="grow">{a.name}{a.role ? <span className="pick-role"> {a.role}</span> : null}</span>
        </label>
      ); }} />
      {/* Board #232 [automapal-orcie-fe-4]: with a filter box, "no match" shows inside an always-mounted status, so it is said. */}
      {agents.length > FILTER_FROM
        ? <div role="status" data-testid={`${idPrefix}-filter-live`}>{needle && shown.length === 0 ? <p className="pop-hint">{tr("picker.noMatch", { q: q.trim() })}</p> : null}</div>
        : null}
    </div>
  );
}
