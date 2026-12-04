import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { insertMention, matchMentionables, mentionQuery, type Mentionable, type MentionQuery } from "./mentions";

const MAX_TEXT = 8000; // the contract's limit for a post body

export function Composer({ onSend, disabled = false, testIdPrefix = "composer", placeholder = "Message", mentionables = [], prefill }: {
  onSend: (text: string) => void; disabled?: boolean; testIdPrefix?: string; placeholder?: string; mentionables?: readonly Mentionable[];
  /** Put this text in the box, focused with the caret at the end. A new `nonce` applies it again. */
  prefill?: { readonly text: string; readonly nonce: number } | undefined;
}) {
  const [value, setValue] = useState("");
  const [query, setQuery] = useState<MentionQuery | undefined>(undefined);
  const [active, setActive] = useState(0);
  const area = useRef<HTMLTextAreaElement>(null);
  const caretAfter = useRef<number | undefined>(undefined);
  // Grow with the text, up to the CSS max-height.
  useLayoutEffect(() => {
    const el = area.current; if (!el) return;
    el.style.height = "auto"; el.style.height = `${el.scrollHeight}px`;
    if (caretAfter.current !== undefined) { el.setSelectionRange(caretAfter.current, caretAfter.current); caretAfter.current = undefined; }
  }, [value]);

  useEffect(() => {
    if (!prefill) return;
    caretAfter.current = prefill.text.length;
    setValue(prefill.text);
    setQuery(undefined);
    area.current?.focus();
  }, [prefill?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps

  const matches = query && mentionables.length > 0 ? matchMentionables(mentionables, query.query) : [];
  const open = matches.length > 0;

  function refresh(text: string, caret: number) {
    const q = mentionQuery(text, caret);
    setQuery(q);
    setActive(0);
  }
  function choose(p: Mentionable) {
    if (!query) return;
    const next = insertMention(value, query, p.name);
    caretAfter.current = next.caret;
    setValue(next.text);
    setQuery(undefined);
  }
  function send() {
    const text = value.trim();
    if (disabled || text.length === 0) return;
    onSend(text);
    setValue("");
    setQuery(undefined);
  }
  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (open) {
      if (e.key === "ArrowDown") { e.preventDefault(); setActive((i) => (i + 1) % matches.length); return; }
      if (e.key === "ArrowUp") { e.preventDefault(); setActive((i) => (i - 1 + matches.length) % matches.length); return; }
      if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); choose(matches[active] ?? matches[0]!); return; }
      if (e.key === "Escape") { e.preventDefault(); setQuery(undefined); return; }
    }
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
  }
  const listId = `${testIdPrefix}-mentions`;
  return (
    <form className="composer" onSubmit={(e) => { e.preventDefault(); send(); }}>
      {open ? (
        <ul className="mention-list" id={listId} role="listbox" data-testid="mention-list" aria-label="Mention">
          {matches.map((p, i) => (
            <li key={p.id} role="option" aria-selected={i === active} data-testid="mention-option"
              className={i === active ? "active" : undefined}
              onMouseDown={(e) => { e.preventDefault(); choose(p); }}>{p.name}</li>
          ))}
        </ul>
      ) : null}
      <textarea ref={area} data-testid={`${testIdPrefix}-input`} placeholder={placeholder} value={value} maxLength={MAX_TEXT} disabled={disabled}
        onChange={(e) => { setValue(e.target.value); refresh(e.target.value, e.target.selectionStart ?? e.target.value.length); }}
        onSelect={(e) => refresh(e.currentTarget.value, e.currentTarget.selectionStart ?? e.currentTarget.value.length)}
        onKeyDown={onKeyDown} aria-label="Message" rows={1}
        aria-autocomplete="list" aria-expanded={open} aria-controls={open ? listId : undefined}
        aria-activedescendant={undefined} />
      <button type="button" data-testid={`${testIdPrefix}-send`} disabled={disabled || value.trim().length === 0} onClick={send} aria-label="Send">Send</button>
    </form>
  );
}
