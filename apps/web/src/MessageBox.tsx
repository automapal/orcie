import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { insertMention, matchMentionables, mentionQuery, type Mentionable, type MentionQuery } from "./mentions";

/** The server's longest message, in characters (spec 01). */
export const MESSAGE_LIMIT = 8000;
/** Show the characters left once fewer than this remain. */
const SHOW_LEFT_BELOW = 500;

/** Unsent text per conversation, kept for as long as the page is open. */
const drafts = new Map<string, string>();
export function clearDrafts(): void { drafts.clear(); }

function touchFirst(): boolean {
  try { return window.matchMedia?.("(pointer: coarse)").matches === true; } catch { return false; }
}

/**
 * Where a message is written (spec 08 section 1.1). Desktop: Enter sends, Shift+Enter is a new line. Phone: Enter is a
 * new line and the button sends. Typing @ offers the conversation's members.
 */
export function MessageBox({ onSend, disabled = false, testIdPrefix = "composer", placeholder = "Message", mentionables = [], prefill, draftKey }: {
  onSend: (text: string) => void; disabled?: boolean; testIdPrefix?: string; placeholder?: string;
  mentionables?: readonly Mentionable[];
  /** Put this text in the box, focused, caret at the end. A new `nonce` applies it again. */
  prefill?: { readonly text: string; readonly nonce: number } | undefined;
  /** Keeps a separate draft per key (a conversation, or a thread). */
  draftKey?: string | undefined;
}) {
  const [text, setText] = useState(() => (draftKey ? drafts.get(draftKey) ?? "" : ""));
  const [mention, setMention] = useState<MentionQuery | undefined>(undefined);
  const [pick, setPick] = useState(0);
  const box = useRef<HTMLTextAreaElement>(null);
  const caretTo = useRef<number | undefined>(undefined);
  const keyRef = useRef(draftKey);

  // Switching conversations: park this draft, bring back the other one.
  useEffect(() => {
    if (keyRef.current === draftKey) return;
    keyRef.current = draftKey;
    setText(draftKey ? drafts.get(draftKey) ?? "" : "");
    setMention(undefined);
  }, [draftKey]);
  useEffect(() => { if (keyRef.current) { if (text) drafts.set(keyRef.current, text); else drafts.delete(keyRef.current); } }, [text]);

  useEffect(() => {
    if (!prefill) return;
    caretTo.current = prefill.text.length;
    setText(prefill.text);
    setMention(undefined);
    box.current?.focus();
  }, [prefill?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps

  // Grow with the text up to the height the stylesheet allows; put the caret back after an insert.
  useLayoutEffect(() => {
    const el = box.current; if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
    if (caretTo.current !== undefined) { el.setSelectionRange(caretTo.current, caretTo.current); caretTo.current = undefined; }
  }, [text]);

  const options = mention && mentionables.length > 0 ? matchMentionables(mentionables, mention.query) : [];
  const listOpen = options.length > 0;
  const left = MESSAGE_LIMIT - text.length;
  const canSend = !disabled && text.trim().length > 0 && left >= 0;

  function track(value: string, caret: number) { setMention(mentionQuery(value, caret)); setPick(0); }
  function choose(o: Mentionable) {
    if (!mention) return;
    const next = insertMention(text, mention, o.name);
    caretTo.current = next.caret;
    setText(next.text);
    setMention(undefined);
  }
  function submit() {
    if (!canSend) return;
    onSend(text.trim());
    setText("");
    setMention(undefined);
  }
  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (listOpen) {
      if (e.key === "ArrowDown") { e.preventDefault(); setPick((i) => (i + 1) % options.length); return; }
      if (e.key === "ArrowUp") { e.preventDefault(); setPick((i) => (i + options.length - 1) % options.length); return; }
      if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); choose(options[pick] ?? options[0]!); return; }
      if (e.key === "Escape") { e.preventDefault(); setMention(undefined); return; }
    }
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && !touchFirst()) { e.preventDefault(); submit(); }
  }

  const listId = `${testIdPrefix}-mention-options`;
  return (
    <form className="mbox" onSubmit={(e) => { e.preventDefault(); submit(); }}>
      {listOpen ? (
        <ul className="mbox-mentions mention-list" id={listId} role="listbox" data-testid="mention-list" aria-label="Members">
          {options.map((o, i) => (
            <li key={o.id} role="option" aria-selected={i === pick} data-testid="mention-option" className={i === pick ? "picked" : undefined}
              onMouseDown={(e) => { e.preventDefault(); choose(o); }}>{o.name}</li>
          ))}
        </ul>
      ) : null}
      <textarea ref={box} data-testid={`${testIdPrefix}-input`} className="mbox-input" rows={1} value={text} placeholder={placeholder}
        maxLength={MESSAGE_LIMIT} disabled={disabled} aria-label={placeholder}
        aria-autocomplete="list" aria-expanded={listOpen} {...(listOpen ? { "aria-controls": listId } : {})}
        onChange={(e) => { setText(e.target.value); track(e.target.value, e.target.selectionStart ?? e.target.value.length); }}
        onSelect={(e) => { const t = e.currentTarget; track(t.value, t.selectionStart ?? t.value.length); }}
        onKeyDown={onKey} />
      {left < SHOW_LEFT_BELOW ? <span className={`mbox-left${left < 0 ? " over" : ""}`} data-testid={`${testIdPrefix}-left`} aria-live="polite">{left}</span> : null}
      <button type="submit" className="mbox-send" data-testid={`${testIdPrefix}-send`} disabled={!canSend}>Send</button>
    </form>
  );
}
