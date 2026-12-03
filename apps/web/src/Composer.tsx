import { useState, type KeyboardEvent } from "react";

const MAX_TEXT = 8000; // the contract's limit for a post body

export function Composer({ onSend, disabled = false, testIdPrefix = "composer" }: { onSend: (text: string) => void; disabled?: boolean; testIdPrefix?: string }) {
  const [value, setValue] = useState("");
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
      <textarea data-testid={`${testIdPrefix}-input`} value={value} maxLength={MAX_TEXT} disabled={disabled} onChange={(e) => setValue(e.target.value)} onKeyDown={onKeyDown} aria-label="Message" rows={2} />
      <button type="button" data-testid={`${testIdPrefix}-send`} disabled={disabled} onClick={send}>Send</button>
    </form>
  );
}
