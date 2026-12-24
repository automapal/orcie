import { useCallback, useEffect, useRef, type RefObject } from "react";

/**
 * #748 [automapal-orcie-fe-3]: where keyboard focus goes after a control that hides itself (Change secrets, Cancel, Save,
 * Remove...). `testid` is looked up inside the row whose `data-testid` is `rowTestid` and whose `data-name` is `row`, or inside
 * `root` (the document if none) when `row` is left out.
 */
export type FocusTo = {
  readonly testid: string; readonly row?: string | undefined; readonly rowTestid?: string | undefined;
  /** #198 [automapal-orcie-fe-4]: the row's dataset key that holds `row` (default "name", e.g. "id" for `data-id`). The row itself may be the target. */
  readonly rowAttr?: string | undefined;
};

/**
 * Returns `focusAfter(to)`: after the next render that shows `to` enabled, focus moves there. Focus that is still on a control
 * (the owner moved on, or the trigger stayed) is left alone; only focus that fell back to the page, or that sits on a control now disabled, is moved.
 */
export function useFocusAfter(root?: RefObject<HTMLElement | null>): (to: FocusTo) => void {
  const want = useRef<FocusTo | undefined>(undefined);
  useEffect(() => {
    const to = want.current;
    if (!to) return;
    const base: ParentNode = root?.current ?? document;
    const scope = to.row === undefined ? base
      : [...base.querySelectorAll<HTMLElement>(`[data-testid="${to.rowTestid ?? ""}"]`)].find((e) => e.dataset[to.rowAttr ?? "name"] === to.row);
    const sel = `[data-testid="${to.testid}"]`;
    const el = scope instanceof HTMLElement && scope.matches(sel) ? scope : scope?.querySelector<HTMLElement>(sel);
    if (!el || el.matches(":disabled")) return; // not shown yet (still busy): try again after the next render
    want.current = undefined;
    // A control that turned disabled has lost focus even where the browser still reports it (focus fixup; not every engine).
    const now = document.activeElement;
    if (now && now !== document.body && now !== el && !now.matches(":disabled")) return;
    el.focus();
  });
  // #287 [automapal-orcie-fe-3]: the same function every render, so callbacks built on it can sit in effect deps.
  return useCallback((to: FocusTo) => { want.current = to; }, []);
}

/**
 * #298 [automapal-orcie-fe-3]: for a control that removes itself (a banner whose last button worked). After the page has
 * rendered, if focus fell back on <body>, it moves to the first of `selectors` that is shown and enabled; else it is left alone.
 */
export function focusIfLost(selectors: readonly string[]): void {
  setTimeout(() => {
    const now = document.activeElement;
    // Focus on a control that turned disabled (it may not have left yet) counts as lost, as in useFocusAfter.
    if (now && now !== document.body && now.isConnected && !now.matches(":disabled")) return;
    for (const sel of selectors) {
      const el = [...document.querySelectorAll<HTMLElement>(sel)].find((e) => e.getClientRects().length > 0 && !e.matches(":disabled"));
      if (el) { el.focus(); return; }
    }
  }, 0);
}
