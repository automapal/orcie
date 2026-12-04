import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";

const MAX_TEXT = 8000; // the contract's limit for a post body

export function Composer({ onSend, disabled = false, testIdPrefix = "composer", placeholder = "Message" }: { onSend: (text: string) => void; disabled?: boolean; testIdPrefix?: string; placeholder?: string }) {
  const [value, setValue] = useState("");
  const area = useRef<HTMLTextAreaElement>(null);
  // Grow with the text, up to the CSS max-height.
  useLayoutEffect(() => { const el = area.current; if (!el) return; el.style.height = "auto"; el.style.height = `${el.scrollHeight}px`; }, [value]);
  function send() {
    const text = value.trim();
    if (disabled || text.length === 0) return;
    onSend(text);
    setValue("");
  }
  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); }
  }
  return (
    <form className="composer" onSubmit={(e) => { e.preventDefault(); send(); }}>
      <textarea ref={area} data-testid={`${testIdPrefix}-input`} placeholder={placeholder} value={value} maxLength={MAX_TEXT} disabled={disabled} onChange={(e) => setValue(e.target.value)} onKeyDown={onKeyDown} aria-label="Message" rows={1} />
      <button type="button" data-testid={`${testIdPrefix}-send`} disabled={disabled || value.trim().length === 0} onClick={send} aria-label="Send">Send</button>
    </form>
  );
}
