import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Avatar } from "./Avatar";
import { uiStatus } from "./status";
import { OrgTreeList, withPeople } from "./OrgTreeList";
import type { AgentStatus } from "./contract";
import { useT } from "./i18n";
import { checkboxesIn, isMoveKey, moveInChecklist, nextIndex } from "./checklistKeys";

export interface PickableAgent { readonly id: string; readonly name: string; readonly status: AgentStatus | string; readonly role?: string | undefined; readonly org?: { readonly manager?: unknown; readonly managerPerson?: unknown } | undefined }

/** Show a filter box once the list is longer than this. */
export const FILTER_FROM = 8;

/**
 * A checklist of agents (U2): a filter box once there are more than a few, and each agent's role in small text so generic
 * names can be told apart. Owner request (2026-12-16): in the org chart's order, reports indented under their manager with a
 * fold per manager; a ticked agent, and any match while filtering, always shows.
 *
 * Picker a11y [automapal-orcie-fe]: while `disabled` (a change is on its way) the boxes stay focusable (aria-disabled, not
 * `disabled`, so focus doesn't fall to the page) and a lock ignores a second Enter or click until the parent has re-rendered
 * idle. The arrow keys move between the boxes; in the filter box (a combobox) they move a highlighted row, named by
 * aria-activedescendant, and Enter ticks it. Escape calls `onClose` (if given) and goes no further. The rows stay native
 * checkboxes rather than role=option: the fold buttons can't live inside a listbox, and the checkboxes keep their own state.
 */
export function AgentPicker({ agents, checked, onToggle, disabled = false, testId, idPrefix, onClose, describedBy }: {
  agents: readonly PickableAgent[]; checked: (id: string) => boolean; onToggle: (id: string) => void;
  disabled?: boolean; testId: string; idPrefix: string;
  /** Escape inside the picker: close just the picker (the caller puts focus back on its opener). */
  onClose?: (() => void) | undefined;
  /** #448 [automapal-orcie-fe-4]: ids that describe an agent's checkbox (the caller's error when that agent's change failed). */
  describedBy?: ((id: string) => string | undefined) | undefined;
}) {
  const tr = useT();
  const base = useId();
  const listId = `${base}list`;
  const optId = (id: string) => `${base}opt-${id}`;
  const [q, setQ] = useState("");
  const [active, setActive] = useState<string | undefined>(undefined);
  const lock = useRef(false);
  // Every render that finds the picker idle releases the lock (in the commit itself, so a click right after it gets through);
  // a busy parent keeps it until its change settles.
  useLayoutEffect(() => { if (!disabled) lock.current = false; });
  const needle = q.trim().toLowerCase();
  const shown = useMemo(() => {
    const hit = needle ? agents.filter((a) => a.name.toLowerCase().includes(needle) || (a.role ?? "").toLowerCase().includes(needle)) : agents;
    return hit;
  }, [agents, needle]);
  const ticked = new Set(agents.filter((a) => checked(a.id)).map((a) => a.id));
  const list = useRef<HTMLDivElement>(null);
  const live = active !== undefined && shown.some((a) => a.id === active) ? active : undefined;
  const filtered = agents.length > FILTER_FROM;
  useEffect(() => { if (live !== undefined) document.getElementById(optId(live))?.scrollIntoView?.({ block: "nearest" }); }, [live]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (id: string) => {
    if (disabled || lock.current) return;
    lock.current = true;
    onToggle(id);
  };
  // The filter box: arrows move the highlighted row through the boxes now on screen (folded reports are skipped).
  const onFilterKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      if (live === undefined) return;
      e.preventDefault();
      toggle(live);
      return;
    }
    if (!isMoveKey(e) || !list.current) return;
    const ids = checkboxesIn(list.current).map((b) => b.dataset.agent ?? "");
    if (ids.length === 0) return;
    e.preventDefault();
    const at = live === undefined ? -1 : ids.indexOf(live);
    setActive(ids[at < 0 ? (e.key === "ArrowUp" || e.key === "End" ? ids.length - 1 : 0) : nextIndex(e.key, at, ids.length)]);
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape" && onClose && !e.defaultPrevented) {
      e.preventDefault(); e.stopPropagation();
      onClose();
      return;
    }
    moveInChecklist(e);
  };
  return (
    <div className="agent-picker" ref={list} onKeyDown={onKey}>
      {filtered ? (
        <input className="picker-filter" data-testid={`${idPrefix}-filter`} type="search" placeholder={tr("picker.filter")} aria-label={tr("picker.filter")}
          role="combobox" aria-expanded="true" aria-controls={listId} aria-autocomplete="list" aria-activedescendant={live !== undefined ? optId(live) : undefined}
          value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onFilterKey} onBlur={() => setActive(undefined)} autoComplete="off" />
      ) : null}
      <OrgTreeList id={listId} items={withPeople(shown)} scope={idPrefix} filtering={needle !== ""} keepOpen={ticked} renderItem={(it) => { if (it.kind !== "agent") return <span>{it.name}</span>; const a = it.agent; return (
        <label className={`pop-row pick-agent${filtered && live === a.id ? " is-active" : ""}`}>
          <input type="checkbox" id={optId(a.id)} data-testid={testId} data-agent={a.id} aria-label={a.name} checked={checked(a.id)}
            // #245 [automapal-orcie-fe]: the role is said after the name, so two agents with one name can be told apart.
            // [automapal-orcie-fe-4] the caller's lines about that agent (describedBy) follow the role.
            aria-describedby={[a.role ? `${base}role-${a.id}` : undefined, describedBy?.(a.id)].filter(Boolean).join(" ") || undefined} aria-disabled={disabled || undefined} onChange={() => toggle(a.id)} />
          <Avatar name={a.name} size="sm" status={uiStatus(a.status)} />
          <span className="grow">{a.name}{a.role ? <span className="pick-role" id={`${base}role-${a.id}`}> {a.role}</span> : null}</span>
        </label>
      ); }} />
      {/* Board #232 [automapal-orcie-fe-4]: with a filter box, "no match" shows inside an always-mounted status, so it is said. */}
      {agents.length > FILTER_FROM
        ? <div role="status" data-testid={`${idPrefix}-filter-live`}>{needle && shown.length === 0 ? <p className="pop-hint">{tr("picker.noMatch", { q: q.trim() })}</p> : null}</div>
        : null}
    </div>
  );
}
