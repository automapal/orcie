// Keyboard a11y sweep [automapal-orcie-fe-3]: a modal dialog (aria-modal) keeps Tab inside itself. Without this, Tab from the
// last field went on to the sidebar and chat behind the backdrop, which a keyboard or screen-reader user can't see or reach back
// from. Put `onKeyDown={trapTab}` on the element that has aria-modal: Tab past the last control comes back to the first, and
// Shift+Tab before the first goes to the last.
import { useEffect, useRef, type KeyboardEvent, type RefObject } from "react";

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

/** Where focus goes when the control that opened a dialog is gone (a menu item in a menu that closed with it). */
export type ReturnFocusTo = RefObject<HTMLElement | null>;

/** A control a keyboard or screen-reader user can be put back on: still in the page, shown, enabled, not inside a dialog. */
/** Connected, enabled, shown and not behind an open modal: somewhere focus can go back to. */
export function canFocus(el: HTMLElement | null | undefined): el is HTMLElement {
  return !!el && el.isConnected && !(el as HTMLButtonElement).disabled && el.getClientRects().length > 0 && !el.closest("[aria-modal=true]");
}

/**
 * #463 a11y: closing a dialog puts focus back where it was before it opened (WCAG 2.4.3). Without this, Esc or Cancel left
 * focus on the body, so a keyboard or screen-reader user had to Tab from the top of the page again.
 * Call it in the dialog component. `active` lets a form that stays on the page (Tasks' Add form) put focus back when it
 * hides; `fallback` is used when the opener went away (a menu item in a menu that closed with the dialog).
 * Focus is only moved when it was lost (the body), never taken from a control the user has since reached.
 */
export function useReturnFocus(options: { active?: boolean; fallback?: () => HTMLElement | null | undefined } = {}): void {
  const { active = true, fallback } = options;
  const back = useRef<HTMLElement | null>(null);
  const was = useRef(false);
  // Read while rendering: a menu that closes as the dialog opens is still in the page, so its item is still the focused one.
  if (active && !was.current && typeof document !== "undefined") {
    const at = document.activeElement;
    back.current = at instanceof HTMLElement && at !== document.body ? at : null;
  }
  was.current = active;
  const mounted = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const fallbackRef = useRef(fallback);
  fallbackRef.current = fallback;
  useEffect(() => {
    if (!active) return;
    mounted.current = true;
    if (timer.current !== undefined) { clearTimeout(timer.current); timer.current = undefined; }
    return () => {
      mounted.current = false;
      // A tick after React removes the dialog. A strict-mode remount sets mounted back to true and cancels this.
      timer.current = setTimeout(() => {
        timer.current = undefined;
        // The page can be gone by then (a test environment torn down after the last unmount): nothing to put focus on.
        // [automapal-orcie-fe-4]
        if (mounted.current) return;
        if (typeof document === "undefined") { back.current = null; return; }
        const at = document.activeElement;
        if (at && at !== document.body && at !== document.documentElement) { back.current = null; return; }
        const pick = fallbackRef.current?.();
        const to = canFocus(back.current) ? back.current : canFocus(pick) ? pick : null;
        if (to) to.focus();
        back.current = null;
      }, 0);
    };
  }, [active]);
}
