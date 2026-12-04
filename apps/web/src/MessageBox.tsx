import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Avatar } from "./Avatar";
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
  const selectTo = useRef<[number, number] | undefined>(undefined);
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
    if (selectTo.current) { el.setSelectionRange(selectTo.current[0], selectTo.current[1]); selectTo.current = undefined; }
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
  /** Bold and Code (U5): wrap the selection in the marker, or put an empty pair at the caret. */
  function wrap(marker: string) {
    const el = box.current; if (!el || disabled) return;
    const s = el.selectionStart ?? text.length, e = el.selectionEnd ?? s;
    const next = text.slice(0, s) + marker + text.slice(s, e) + marker + text.slice(e);
    if (next.length > MESSAGE_LIMIT) return;
    selectTo.current = [s + marker.length, e + marker.length];
    setText(next);
    el.focus();
  }
  /** The @ button (U5): type an @ at the caret and open the member list. */
  function startMention() {
    const el = box.current; if (!el || disabled) return;
    const s = el.selectionStart ?? text.length, e = el.selectionEnd ?? s;
    const before = text.slice(0, s);
    const at = (before === "" || /\s$/.test(before) ? "" : " ") + "@";
    const next = before + at + text.slice(e);
    if (next.length > MESSAGE_LIMIT) return;
    caretTo.current = s + at.length;
    setText(next);
    track(next, s + at.length);
    el.focus();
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
              onMouseDown={(e) => { e.preventDefault(); choose(o); }}>
              <Avatar name={o.name} size="sm" /><span className="mention-name">{o.name}</span>{o.role ? <span className="mention-role">{o.role}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
      <textarea ref={box} data-testid={`${testIdPrefix}-input`} className="mbox-input" rows={1} value={text} placeholder={placeholder}
        maxLength={MESSAGE_LIMIT} disabled={disabled} aria-label={placeholder}
        aria-autocomplete="list" aria-expanded={listOpen} {...(listOpen ? { "aria-controls": listId } : {})}
        onChange={(e) => { setText(e.target.value); track(e.target.value, e.target.selectionStart ?? e.target.value.length); }}
        onSelect={(e) => { const t = e.currentTarget; track(t.value, t.selectionStart ?? t.value.length); }}
        onKeyDown={onKey} />
      <div className="mbox-bar">
        <button type="button" className="mbox-tool" data-testid={`${testIdPrefix}-bold`} title="Bold" aria-label="Bold" disabled={disabled} onMouseDown={(e) => e.preventDefault()} onClick={() => wrap("**")}>
          <svg className="mbox-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h6a3.5 3.5 0 010 7H7zM7 12h7a3.5 3.5 0 010 7H7z" /></svg>
        </button>
        <button type="button" className="mbox-tool" data-testid={`${testIdPrefix}-code`} title="Code" aria-label="Code" disabled={disabled} onMouseDown={(e) => e.preventDefault()} onClick={() => wrap("`")}>
          <svg className="mbox-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 7l-5 5 5 5M15 7l5 5-5 5" /></svg>
        </button>
        {mentionables.length > 0 ? (
          <button type="button" className="mbox-tool" data-testid={`${testIdPrefix}-at`} title="Mention an agent" aria-label="Mention an agent" disabled={disabled} onMouseDown={(e) => e.preventDefault()} onClick={startMention}>
            <svg className="mbox-ic" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3.5" /><path d="M15.5 12v1.5a2.5 2.5 0 005 0V12a8.5 8.5 0 10-3.4 6.8" /></svg>
          </button>
        ) : null}
        <span className="mbox-space" />
        {left < SHOW_LEFT_BELOW ? <span className={`mbox-left${left < 0 ? " over" : ""}`} data-testid={`${testIdPrefix}-left`} aria-live="polite">{left}</span> : null}
        <span className="mbox-hint" aria-hidden="true"><kbd>Shift</kbd>+<kbd>Enter</kbd> for a new line</span>
        <button type="submit" className="mbox-send" data-testid={`${testIdPrefix}-send`} disabled={!canSend} aria-label="Send" title="Send">
          <svg className="mbox-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12l16-8-6 16-3-7-7-1z" /></svg>
        </button>
      </div>
    </form>
  );
}
