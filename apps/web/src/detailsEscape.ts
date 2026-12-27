import type { KeyboardEvent } from "react";

/**
 * A native <details> ignores Escape, so an open one stayed open with focus inside it. Escape closes it and leaves focus on its
 * summary (rooms a11y [automapal-orcie-fe-3], shared for the profile and hire forms in #224 [automapal-orcie-frontend]).
 */
export function closeOnEscape(e: KeyboardEvent<HTMLDetailsElement>): void {
  if (e.key !== "Escape" || e.defaultPrevented || !e.currentTarget.open) return;
  e.preventDefault(); e.stopPropagation();
  e.currentTarget.open = false;
  e.currentTarget.querySelector<HTMLElement>("summary")?.focus();
}
