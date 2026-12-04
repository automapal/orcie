import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Avatar } from "./Avatar";

/** One thing the switcher can jump to. `run` does the jump; the switcher closes afterwards. */
export interface SwitchItem {
  readonly key: string;
  readonly kind: "room" | "agent" | "chat" | "person" | "page";
  readonly label: string;
  readonly sub?: string | undefined;
  readonly run: () => void;
}

const KIND_WORD: Readonly<Record<SwitchItem["kind"], string>> = { room: "Room", agent: "Agent", chat: "Agent chat", person: "Person", page: "Page" };
const MAX_SHOWN = 30;

/** Name match first, then a match anywhere in the label or the line under it. Plain text, no patterns. */
export function rankItems(items: readonly SwitchItem[], query: string): SwitchItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return items.slice(0, MAX_SHOWN);
  const name = (i: SwitchItem) => i.label.toLowerCase();
  const starts = items.filter((i) => name(i).startsWith(q));
  const inName = items.filter((i) => !name(i).startsWith(q) && name(i).includes(q));
  const inSub = items.filter((i) => !name(i).includes(q) && (i.sub ?? "").toLowerCase().includes(q));
  return [...starts, ...inName, ...inSub].slice(0, MAX_SHOWN);
}

/**
 * Ctrl+K quick switcher (U9), keyboard first: type to narrow, Up and Down to move, Enter to open, Escape to close.
 * Rooms, agents, agent chats, people and the owner pages; message search joins once its route exists.
 */
export function QuickSwitcher({ items, onClose }: { items: readonly SwitchItem[]; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const shown = useMemo(() => rankItems(items, query), [items, query]);
  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => { setActive(0); }, [query]);
  useEffect(() => { list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView?.({ block: "nearest" }); }, [active]);

  function choose(i: SwitchItem | undefined) { if (!i) return; onClose(); i.run(); }
  function onKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, Math.max(shown.length - 1, 0))); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (e.key === "Enter") { e.preventDefault(); choose(shown[active]); }
    else if (e.key === "Escape") { e.preventDefault(); onClose(); }
  }
  const listId = "quick-switch-list";
  return (
    <div className="qs-backdrop" data-testid="quick-switch" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="qs" role="dialog" aria-modal="true" aria-label="Jump to">
        <input ref={input} className="qs-input" data-testid="quick-switch-input" type="search" placeholder="Jump to a room, agent, person or page"
          role="combobox" aria-expanded="true" aria-controls={listId} aria-activedescendant={shown[active] ? `qs-${shown[active].key}` : undefined}
          value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={onKey} autoComplete="off" spellCheck={false} />
        <ul className="qs-list" id={listId} role="listbox" ref={list}>
          {shown.map((i, n) => (
            <li key={i.key} id={`qs-${i.key}`} role="option" aria-selected={n === active} data-index={n} data-testid="quick-switch-option"
              className={n === active ? "qs-item on" : "qs-item"} onMouseEnter={() => setActive(n)} onMouseDown={(e) => { e.preventDefault(); choose(i); }}>
              {i.kind === "room" ? <span className="qs-ico" aria-hidden="true">#</span> : i.kind === "page" ? <span className="qs-ico" aria-hidden="true">›</span> : <Avatar name={i.label} size="sm" />}
              <span className="qs-label">{i.label}</span>
              {i.sub ? <span className="qs-sub">{i.sub}</span> : null}
              <span className="qs-kind">{KIND_WORD[i.kind]}</span>
            </li>
          ))}
          {shown.length === 0 ? <li className="qs-empty">Nothing matches “{query.trim()}”.</li> : null}
        </ul>
        <p className="qs-help"><kbd>↑</kbd><kbd>↓</kbd> to move · <kbd>Enter</kbd> to open · <kbd>Esc</kbd> to close</p>
      </div>
    </div>
  );
}
