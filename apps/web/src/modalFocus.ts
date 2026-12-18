// Keyboard a11y sweep [automapal-orcie-fe-3]: a modal dialog (aria-modal) keeps Tab inside itself. Without this, Tab from the
// last field went on to the sidebar and chat behind the backdrop, which a keyboard or screen-reader user can't see or reach back
// from. Put `onKeyDown={trapTab}` on the element that has aria-modal: Tab past the last control comes back to the first, and
// Shift+Tab before the first goes to the last.
import type { KeyboardEvent } from "react";

const FOCUSABLE = "a[href], button, input, select, textarea, summary, [tabindex], [contenteditable=true]";

/** The controls Tab can reach inside `box`, in order: enabled, shown, not taken out with tabindex=-1. */
export function tabStops(box: HTMLElement): HTMLElement[] {
  return Array.from(box.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) =>
    !(el as HTMLButtonElement).disabled && el.tabIndex >= 0 && !el.closest("[hidden], [inert]")
    && (el.getClientRects().length > 0 || el === document.activeElement)
    && !(el instanceof HTMLInputElement && el.type === "hidden"));
}

export function trapTab(e: KeyboardEvent<HTMLElement>): void {
  if (e.key !== "Tab" || e.defaultPrevented) return;
  const box = e.currentTarget;
  const stops = tabStops(box);
  if (stops.length === 0) { e.preventDefault(); return; }
  const first = stops[0]!, last = stops[stops.length - 1]!;
  const at = document.activeElement;
  if (e.shiftKey ? at === first || !box.contains(at) : at === last || !box.contains(at)) {
    e.preventDefault();
    (e.shiftKey ? last : first).focus();
  }
}
