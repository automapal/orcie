import { useId, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { useT } from "./i18n";

/** One model in a picker: its id, the words shown, and whether it can be picked. */
export interface ModelOption { value: string; label: string; disabled?: boolean }

/** From this many models on, the picker gets a filter box (an account can list dozens). */
export const LONG_MODEL_LIST = 12;

/** Case-insensitive match on the id and the shown words; every word typed must appear. */
export function matchesModel(o: ModelOption, filter: string): boolean {
  const hay = `${o.value} ${o.label}`.toLowerCase();
  return filter.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}

/**
 * A model field: caption, native select and, for long lists, a filter box. The
 * caption is a label for the select itself (not wrapped around the filter), and
 * the chosen model always stays in the list, so filtering never changes the pick.
 */
export function ModelSelect({ testId, value, options, onChange, selectRef, disabled, caption, className }: {
  testId: string; value: string; options: readonly ModelOption[]; onChange: (v: string) => void;
  selectRef?: Ref<HTMLSelectElement>; disabled?: boolean; caption: ReactNode; className: string;
}) {
  const tr = useT();
  const [filter, setFilter] = useState("");
  const id = useId();
  const long = options.length >= LONG_MODEL_LIST;
  const q = long ? filter.trim() : "";
  const shown = q ? options.filter((o) => o.value === value || matchesModel(o, q)) : options;
  const others = shown.filter((o) => o.value !== value).length;
  const own = useRef<HTMLSelectElement | null>(null);
  const setSelect = (el: HTMLSelectElement | null) => {
    own.current = el;
    if (typeof selectRef === "function") selectRef(el);
    else if (selectRef) (selectRef as { current: HTMLSelectElement | null }).current = el;
  };
  // ModelSelect a11y [automapal-orcie-fe-2]: in the filter, Enter (or Down) goes to the select instead of submitting the form
  // around it, and Escape clears the words typed without closing the dialog around it; Escape on an empty filter is left to
  // the page (it closes the dialog, as before).
  function onFilterKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter" || e.key === "ArrowDown") { e.preventDefault(); own.current?.focus(); return; }
    if (e.key === "Escape" && filter !== "") { e.preventDefault(); e.stopPropagation(); setFilter(""); }
  }
  // #250 [automapal-orcie-fe]: while words are typed, the select is described by the match count too, so Enter from the filter
  // lands on a select that says how many models it shows.
  return (
    <div className={`${className} model-field`}>
      <label htmlFor={`${id}-s`}>{caption}</label>
      {long ? (
        <input type="search" className="model-filter" data-testid={`${testId}-filter`} value={filter} disabled={disabled}
          placeholder={tr("modelSelect.filter", { count: options.length })} aria-label={tr("modelSelect.filterLabel", { count: options.length })} aria-controls={`${id}-s`} aria-describedby={`${id}-m`}
          autoComplete="off" spellCheck={false} onChange={(e) => setFilter(e.target.value)} onKeyDown={onFilterKey} />
      ) : null}
      <select ref={setSelect} id={`${id}-s`} data-testid={testId} aria-describedby={q ? `${id}-m` : undefined} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
        {shown.map((o) => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>)}
      </select>
      {/* The count is a live region that is there from the start (empty until something is typed), so the first count is read. */}
      {long ? (
        <span className="hint" id={`${id}-m`} data-testid={`${testId}-matches`} role="status">
          {!q ? "" : others === 0 ? tr("modelSelect.none") : tr("modelSelect.matches", { count: others })}
        </span>
      ) : null}
    </div>
  );
}
