import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type JSX } from "react";
import { Avatar } from "./Avatar";
import { useT, type TKey } from "./i18n";
import { trapTab, useReturnFocus } from "./modalFocus";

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

const KIND_WORD: Readonly<Record<SwitchItem["kind"], TKey>> = { room: "qs.kind.room", agent: "qs.kind.agent", chat: "qs.kind.chat", person: "qs.kind.person", page: "qs.kind.page", message: "qs.kind.message" };
const SEARCH_DELAY_MS = 250;

/** An option's parts are separate spans, so a screen reader ran them together ("Eechoin echoecho"). A visually hidden,
 * localized separator before each later part makes the name read "Echo, Writer, Agent" while the name still comes from the
 * visible text (no aria-label, so it never drifts from what is shown). [automapal-orcie-fe-4] */
function Sep() {
  const tr = useT();
  return <span className="sr-only">{tr("qs.sep")}</span>;
}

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
  const tr = useT();
  // A11y pass: on a phone the opener is in the sidebar, which hides once a result opens; focus then goes to the opened chat's
  // message box (the skip link's target) or the page's title, not lost to the page.
  useReturnFocus({ fallback: () => document.querySelector<HTMLElement>("main .mbox-input:not(:disabled)") ?? document.querySelector<HTMLElement>("main h1[tabindex], main h2[tabindex]") });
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
  // #390 [automapal-orcie-fe-3]: when the list shrinks (message hits replaced, items changed), the active option stays one that
  // is shown, so aria-activedescendant never points at nothing and the next arrow key moves from what is there.
  useEffect(() => { setActive((a) => Math.min(a, Math.max(shown.length - 1, 0))); }, [shown.length]);
  // #390: an IME (Chinese pinyin, Japanese) uses Enter to pick a candidate, Escape to drop it and the arrows to move between
  // candidates. While it composes, those keys belong to it: Enter must not open a result, nor Escape close the switcher.
  // Some browsers send the closing Enter after compositionend (keyCode 229), so both the event and our own flag are checked.
  const composing = useRef(false);
  // #390: option ids are unique to this switcher, so aria-activedescendant can't resolve to another element on the page.
  const uid = useId();
  const optId = (i: SwitchItem) => `${uid}-opt-${i.key}`;
  useEffect(() => { list.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView?.({ block: "nearest" }); }, [active]);

  function choose(i: SwitchItem | undefined) { if (!i) return; onClose(); i.run(); }
  function onKey(e: KeyboardEvent<HTMLInputElement>) {
    if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, Math.max(shown.length - 1, 0))); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (e.key === "Enter") { e.preventDefault(); choose(shown[active]); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); }
  }
  const listId = "quick-switch-list";
  const helpId = "quick-switch-help";
  return (
    <div className="qs-backdrop" data-testid="quick-switch" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="qs" role="dialog" aria-modal="true" onKeyDown={trapTab} aria-label={tr("qs.label")}>
        {/* A11y pass: the field has its own name (a placeholder is not one), says it opens a list, and is open only when
            the list has something in it. The key help is its description, so a screen reader hears it on small screens too. */}
        <input ref={input} className="qs-input" data-testid="quick-switch-input" type="search" placeholder={tr("qs.placeholder")}
          aria-label={tr("qs.placeholder")} aria-describedby={helpId} aria-autocomplete="list"
          role="combobox" aria-expanded={shown.length > 0} aria-controls={listId} aria-activedescendant={shown[active] ? optId(shown[active]) : undefined}
          value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={onKey}
          onCompositionStart={() => { composing.current = true; }}
          onCompositionEnd={() => { setTimeout(() => { composing.current = false; }, 0); }} autoComplete="off" spellCheck={false} />
        {/* #390: the list has its own name, so moving into it says "Results" rather than nothing. */}
        <ul className="qs-list" id={listId} role="listbox" ref={list} aria-label={tr("qs.results")}>
          {shown.map((i, n) => (
            <li key={i.key} id={optId(i)} role="option" aria-selected={n === active} data-index={n} data-testid="quick-switch-option"
              className={n === active ? "qs-item on" : "qs-item"} onMouseEnter={() => setActive(n)} onMouseDown={(e) => { e.preventDefault(); choose(i); }}>
              {i.kind === "room" ? <span className="qs-ico" aria-hidden="true">#</span> : i.kind === "page" ? <span className="qs-ico" aria-hidden="true">›</span> : <Avatar name={i.label} size="sm" />}
              <span className="qs-label">{i.label}</span>
              {i.kind === "message" && i.snippet !== undefined
                ? <span className="qs-hit">{i.sub ? <span className="qs-where" data-testid="quick-switch-where"><Sep />{tr("qs.where", { where: i.sub })}</span> : null}<span className="qs-sub qs-snippet"><Sep /><Highlighted text={i.snippet} marks={i.marks ?? []} /></span></span>
                : i.sub ? <span className="qs-sub"><Sep />{i.sub}</span> : null}
              <span className="qs-kind"><Sep />{tr(KIND_WORD[i.kind])}</span>
            </li>
          ))}
        </ul>
        {/* A listbox holds options only; "searching" and "nothing matches" are spoken from a polite status line beside it. */}
        <div role="status" aria-live="polite" data-testid="quick-switch-status">
          {searching ? <p className="qs-empty" data-testid="quick-switch-searching">{tr("qs.searching")}</p> : null}
          {shown.length === 0 && !searching ? <p className="qs-empty">{tr("qs.none", { query: query.trim() })}</p> : null}
          {shown.length > 0 && !searching && query.trim() ? <span className="sr-only">{tr("qs.count", { count: shown.length })}</span> : null}
        </div>
        <p className="qs-help" id={helpId}><kbd>↑</kbd><kbd>↓</kbd> {tr("qs.help.move")} · <kbd>{tr("qs.key.enter")}</kbd> {tr("qs.help.open")} · <kbd>{tr("qs.key.esc")}</kbd> {tr("qs.help.close")}</p>
      </div>
    </div>
  );
}
