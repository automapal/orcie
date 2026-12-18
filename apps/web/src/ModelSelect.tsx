import { useId, useState, type ReactNode, type Ref } from "react";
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
  return (
    <div className={`${className} model-field`}>
      <label htmlFor={`${id}-s`}>{caption}</label>
      {long ? (
        <input type="search" className="model-filter" data-testid={`${testId}-filter`} value={filter} disabled={disabled}
          placeholder={tr("modelSelect.filter", { count: options.length })} aria-label={tr("modelSelect.filterLabel", { count: options.length })} aria-controls={`${id}-s`}
          autoComplete="off" spellCheck={false} onChange={(e) => setFilter(e.target.value)} />
      ) : null}
      <select ref={selectRef} id={`${id}-s`} data-testid={testId} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
        {shown.map((o) => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>)}
      </select>
      {q ? (
        <span className="hint" data-testid={`${testId}-matches`} role="status">
          {others === 0 ? tr("modelSelect.none") : tr("modelSelect.matches", { count: others })}
        </span>
      ) : null}
    </div>
  );
}
