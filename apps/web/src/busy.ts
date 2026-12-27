// #304/#305 [automapal-orcie-fe-2]: a busy button keeps focus (aria-disabled, not disabled) and doesn't act twice; Escape closes a confirm.
import { useCallback, useRef, useState, type KeyboardEvent } from "react";

/**
 * onKeyDown for a confirm or panel: Escape calls `close`.
 * [automapal-orcie-be-2] Lead #321: an Escape something inside already handled (default prevented, e.g. a SecretInput or an
 * inner confirm) isn't acted on twice, for every caller (Providers.tsx re-exports this one).
 */
export const onEscape = (close: () => void) => (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented) { e.preventDefault(); close(); } };

/** `start()` is false while a call is already out (a second press does nothing); `end()` lets go. */
export function useBusy() {
  const ref = useRef(false);
  const [busy, setBusy] = useState(false);
  const start = useCallback(() => { if (ref.current) return false; ref.current = true; setBusy(true); return true; }, []);
  const end = useCallback(() => { ref.current = false; setBusy(false); }, []);
  const isBusy = useCallback(() => ref.current, []);
  return { busy, start, end, isBusy };
}
