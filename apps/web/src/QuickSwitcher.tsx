import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type JSX } from "react";
import { Avatar } from "./Avatar";
import { t, useT } from "./i18n";
import { rich } from "./i18n/rich";

/** One thing the switcher can jump to. `run` does the jump; the switcher closes afterwards. */
export interface SwitchItem {
  readonly key: string;
  readonly kind: "room" | "agent" | "chat" | "person" | "page" | "message";
  readonly label: string;
  readonly sub?: string | undefined;
  readonly run: () => void;
  /** Message hits (U9): plain-text snippet and [start, end) offsets to highlight. */
  readonly snippet?: string;
  readonly marks?: ReadonlyArray<readonly [number, number]>;
}

// #189 (D140): the switcher's words in en and zh-CN through t(); the English is unchanged. [automapal-orcie-fe-4]
const KIND_KEY = { room: "qs.kind.room", agent: "qs.kind.agent", chat: "qs.kind.chat", person: "qs.kind.person", page: "qs.kind.page", message: "qs.kind.message" } as const satisfies Readonly<Record<SwitchItem["kind"], string>>;
const SEARCH_DELAY_MS = 250;
/** Key caps: the key's own name, the same in every language. */
const KEY_ENTER = "Enter", KEY_ESC = "Esc";

/** The snippet as text, with the marked ranges wrapped in <mark>. Never markup from the server. */
function Highlighted({ text, marks }: { text: string; marks: ReadonlyArray<readonly [number, number]> }) {
  const parts: JSX.Element[] = [];
  let at = 0;
  [...marks].sort((a, b) => a[0] - b[0]).forEach(([s, e], i) => {
    if (s < at || e > text.length) return;
    if (s > at) parts.push(<span key={`t${i}`}>{text.slice(at, s)}</span>);
    parts.push(<mark key={`m${i}`}>{text.slice(s, e)}</mark>);
    at = e;
  });
  if (at < text.length) parts.push(<span key="rest">{text.slice(at)}</span>);
  return <>{parts}</>;
}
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
export function QuickSwitcher({ items, onClose, searchMessages }: {
  items: readonly SwitchItem[]; onClose: () => void;
  /** U9: message search; answers items of kind "message". Absent: no message results. */
  searchMessages?: ((q: string) => Promise<readonly SwitchItem[]>) | undefined;
}) {
  useT(); // re-render in the new language
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<readonly SwitchItem[]>([]);
  const [searching, setSearching] = useState(false);
  useEffect(() => {
    const q = query.trim();
    if (!searchMessages || q.length < 2) { setHits([]); setSearching(false); return; }
    let live = true;
    setSearching(true);
    const t = setTimeout(() => {
      searchMessages(q).then((h) => { if (live) setHits(h); }).catch(() => { if (live) setHits([]); }).finally(() => { if (live) setSearching(false); });
    }, SEARCH_DELAY_MS);
    return () => { live = false; clearTimeout(t); };
  }, [query, searchMessages]);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const named = useMemo(() => rankItems(items, query), [items, query]);
  const shown = useMemo(() => [...named, ...hits], [named, hits]);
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
      <div className="qs" role="dialog" aria-modal="true" aria-label={t("qs.label")}>
        <input ref={input} className="qs-input" data-testid="quick-switch-input" type="search" placeholder={t("qs.placeholder")}
          role="combobox" aria-expanded="true" aria-controls={listId} aria-activedescendant={shown[active] ? `qs-${shown[active].key}` : undefined}
          value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={onKey} autoComplete="off" spellCheck={false} />
        <ul className="qs-list" id={listId} role="listbox" ref={list}>
          {shown.map((i, n) => (
            <li key={i.key} id={`qs-${i.key}`} role="option" aria-selected={n === active} data-index={n} data-testid="quick-switch-option"
              className={n === active ? "qs-item on" : "qs-item"} onMouseEnter={() => setActive(n)} onMouseDown={(e) => { e.preventDefault(); choose(i); }}>
              {i.kind === "room" ? <span className="qs-ico" aria-hidden="true">#</span> : i.kind === "page" ? <span className="qs-ico" aria-hidden="true">›</span> : <Avatar name={i.label} size="sm" />}
              <span className="qs-label">{i.label}</span>
              {i.kind === "message" && i.snippet !== undefined
                ? <span className="qs-hit">{i.sub ? <span className="qs-where" data-testid="quick-switch-where">{t("qs.in", { where: i.sub })}</span> : null}<span className="qs-sub qs-snippet"><Highlighted text={i.snippet} marks={i.marks ?? []} /></span></span>
                : i.sub ? <span className="qs-sub">{i.sub}</span> : null}
              <span className="qs-kind">{t(KIND_KEY[i.kind])}</span>
            </li>
          ))}
          {searching ? <li className="qs-empty" data-testid="quick-switch-searching">{t("qs.searching")}</li> : null}
          {shown.length === 0 && !searching ? <li className="qs-empty">{t("qs.nothing", { query: query.trim() })}</li> : null}
        </ul>
        <p className="qs-help">{rich(t("qs.help"), { up: <kbd>↑</kbd>, down: <kbd>↓</kbd>, enter: <kbd>{KEY_ENTER}</kbd>, esc: <kbd>{KEY_ESC}</kbd> })}</p>
      </div>
    </div>
  );
}
