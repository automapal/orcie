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

/** The `data-testid` of the control that has focus now: where to send focus back once a busy dialog enables it again. */
export function focusedTestid(): string | undefined {
  return (document.activeElement as HTMLElement | null)?.dataset?.testid;
}

/**
 * Returns `focusAfter(to)`: after the next render that shows `to` enabled, focus moves there. Focus that is still on a control
 * (the owner moved on, or the trigger stayed) is left alone; only focus that fell back to the page, or that sits on a control now disabled, is moved.
 */
export function useFocusAfter(root?: RefObject<HTMLElement | null>): (to: FocusTo) => void {
  const want = useRef<FocusTo | undefined>(undefined);
  // [automapal-orcie-frontend] An effect still pending from the commit before (the trigger's busy render) can run after the
  // answer set `want`, on the old page with focus still on the trigger. Leaving focus alone there once keeps `want` for the next
  // commit (Delete on Passwords left focus on the page about one time in four).
  const spared = useRef(false);
  // #334 [automapal-orcie-fe-2]: a busy trigger that is aria-disabled (not disabled) keeps focus while its request runs. Focus
  // still on that same control when the answer renders is the trigger staying, not the owner moving on, so it is moved.
  const from = useRef<Element | null>(null);
  useEffect(() => {
    const to = want.current;
    if (!to) return;
    const base: ParentNode = root?.current ?? document;
    const scope = to.row === undefined ? base
      : [...base.querySelectorAll<HTMLElement>(`[data-testid="${to.rowTestid ?? ""}"]`)].find((e) => e.dataset[to.rowAttr ?? "name"] === to.row);
    const sel = `[data-testid="${to.testid}"]`;
    const el = scope instanceof HTMLElement && scope.matches(sel) ? scope : scope?.querySelector<HTMLElement>(sel);
    if (!el || el.matches(":disabled")) return; // not shown yet (still busy): try again after the next render
    // A control that turned disabled, or that sits in a part of the page just hidden, has lost focus even where the browser still
    // reports it (focus fixup runs after this effect; not every engine). #293: a button can hide the panel it is in.
    // [automapal-orcie-frontend] So has one just taken out of the page (Chrome can still report it here: Delete on Passwords).
    const now = document.activeElement;
    if (now && now !== document.body && now !== el && now !== from.current && now.isConnected && !now.matches(":disabled") && !now.closest("[hidden]")) {
      if (spared.current) { want.current = undefined; spared.current = false; from.current = null; } else spared.current = true;
      return;
    }
    want.current = undefined; spared.current = false; from.current = null;
    el.focus();
  });
  // #287 [automapal-orcie-fe-3]: the same function every render, so callbacks built on it can sit in effect deps.
  return useCallback((to: FocusTo) => {
    want.current = to; spared.current = false;
    const now = document.activeElement;
    from.current = now?.getAttribute("aria-disabled") === "true" ? now : null;
  }, []);
}
