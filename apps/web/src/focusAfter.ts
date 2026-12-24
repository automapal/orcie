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
 * Returns `focusAfter(to)`: once `to` is shown enabled (after a render of the owner, or within a few frames if only a child
 * draws it), focus moves there. Focus that is still on a control (the owner moved on, or the trigger stayed) is left alone;
 * only focus that fell back to the page, or that sits on a control now disabled, is moved.
 */
export function useFocusAfter(root?: RefObject<HTMLElement | null>): (to: FocusTo) => void {
  const want = useRef<FocusTo | undefined>(undefined);
  const find = useCallback((to: FocusTo): HTMLElement | undefined => {
    const base: ParentNode = root?.current ?? document;
    const scope = to.row === undefined ? base
      : [...base.querySelectorAll<HTMLElement>(`[data-testid="${to.rowTestid ?? ""}"]`)].find((e) => e.dataset[to.rowAttr ?? "name"] === to.row);
    const sel = `[data-testid="${to.testid}"]`;
    const el = scope instanceof HTMLElement && scope.matches(sel) ? scope : scope?.querySelector<HTMLElement>(sel);
    return el && !el.matches(":disabled") ? el : undefined;
  }, [root]);
  // One try: true once the request is settled (focus moved, or left on the control the owner chose), false to try again later.
  const attempt = useCallback((): boolean => {
    const to = want.current;
    if (!to) return true;
    const el = find(to);
    if (!el) return false; // not shown yet (still busy): try again after the next render or frame
    want.current = undefined;
    // A control that turned disabled has lost focus even where the browser still reports it (focus fixup; not every engine).
    const now = document.activeElement;
    if (now && now !== document.body && now !== el && !now.matches(":disabled")) return true;
    el.focus();
    return true;
  }, [find]);
  useEffect(() => {
    if (attempt()) return;
    // #282 [automapal-orcie-fe-2]: the target can come in with a render of a child only (this effect doesn't run then), so
    // keep looking for a while too (release 24976e8: focus stayed off the switch after an ask-grant). A time budget on timers,
    // not animation frames: a loaded run can keep the switch busy past a few dozen frames, and frames can be starved there.
    const until = Date.now() + RETRY_MS;
    let id: ReturnType<typeof setTimeout> | undefined;
    const next = () => { if (!attempt() && Date.now() < until) id = setTimeout(next, RETRY_EVERY_MS); };
    id = setTimeout(next, RETRY_EVERY_MS);
    return () => clearTimeout(id);
  });
  // #287 [automapal-orcie-fe-3]: the same function every render, so callbacks built on it can sit in effect deps.
  return useCallback((to: FocusTo) => { want.current = to; }, []);
}

const RETRY_MS = 5_000;
const RETRY_EVERY_MS = 50;
