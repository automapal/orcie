// A field for a secret the owner pastes (a Claude token now, vault passwords later). QA's rule (D59): it must never show the
// secret in plain text, and the browser must not offer to save it as a password. A `type="password"` field triggers Chrome's
// "Save password?" whatever `autocomplete` says, so where the engine can hide characters with `-webkit-text-security` the field
// is plain text with its characters drawn as discs; anywhere else it falls back to `type="password"`. Never a reveal toggle.
//
// Uncontrolled on purpose: React mirrors a controlled input's value into its `value` attribute, which would put the secret in
// the page's HTML. Here the secret lives only in the element's own value; the caller reads it through `inputRef` when sending
// and clears it with `clearSecret`. Never in React state, browser storage, the address or the page's text.
import { useT } from "./i18n";
import { useEffect, useId, useMemo, type KeyboardEvent, type RefObject } from "react";

export function canMaskText(): boolean {
  return typeof CSS !== "undefined" && typeof CSS.supports === "function" && CSS.supports("-webkit-text-security", "disc");
}

export function clearSecret(ref: RefObject<HTMLInputElement | null>): void { if (ref.current) ref.current.value = ""; }

export function SecretInput({ inputRef, onFilled, onEscape, label, testId, disabled = false, invalid = false, errorId, describedFirst, describedBy: more, autoFocus = false }: {
  inputRef: RefObject<HTMLInputElement | null>; onFilled: (filled: boolean) => void; onEscape?: (() => void) | undefined; label: string; testId: string;
  disabled?: boolean; invalid?: boolean;
  /** Next-1 [automapal-orcie-frontend]: the id of the caller's error line; while `invalid`, the field is described by it first, then by the hidden-text hint. */
  errorId?: string | undefined;
  /** #437 [automapal-orcie-fe-4]: the id of a caller's error that is not about the value (so not `invalid`); still read first, before the hint. */
  describedFirst?: string | undefined;
  /** #437 [automapal-orcie-fe-4]: ids of the caller's own lines about the field (its steps, an error not about the value), read after the hint. */
  describedBy?: string | undefined; autoFocus?: boolean;
}) {
  const masked = useMemo(canMaskText, []);
  // Leaving the page (or closing the card) empties the field. The element is taken here because React has already cleared
  // the ref by the time an unmount cleanup runs, so a caller's own `clearSecret(ref)` there would find nothing.
  useEffect(() => { const el = inputRef.current; return () => { if (el) el.value = ""; }; }, [inputRef]);
  // [automapal-orcie-fe-3] While busy (read-only) Escape is held here, so a save on its way isn't cancelled from the field.
  function key(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key !== "Escape" || !onEscape) return;
    e.preventDefault();
    if (!disabled) onEscape();
  }
  // QA: a text field drawn as discs is still read out by a screen reader; say so (the owner pastes, rarely reads it back).
  const tr = useT();
  // Next-1 [automapal-orcie-frontend]: useId, not `${testId}-hidden-hint`: two cards with one testId can't share an id.
  const hintId = useId();
  const describedBy = [invalid && errorId ? errorId : describedFirst, hintId, more].filter(Boolean).join(" ");
  return (
    <>
    <span id={hintId} className="sr-only">{tr("secret.hiddenHint")}</span>
    <input ref={inputRef} aria-describedby={describedBy} data-testid={testId} aria-label={label} className={masked ? "secret-input masked" : "secret-input"}
      type={masked ? "text" : "password"} autoComplete="off" spellCheck={false} autoCapitalize="off" autoCorrect="off"
      data-1p-ignore="true" data-lpignore="true" data-form-type="other" readOnly={disabled} aria-disabled={disabled || undefined} aria-invalid={invalid}
      autoFocus={autoFocus} onChange={(e) => onFilled(e.target.value.trim() !== "")} onKeyDown={key} />
    </>
  );
}
