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
 * Returns `focusAfter(to)`: once `to` is shown enabled (after a render of the owner, or within a few frames if a child draws
 * it), focus moves there. Focus that is still on a control (the owner moved on, or the trigger stayed) is left alone; only
 * focus that fell back to the page, or that sits on a control now disabled or aria-disabled, is moved. #282
 * [automapal-orcie-fe-2]: for a few frames after the move, focus that falls back to the page goes to the target again.
 */
export function useFocusAfter(root?: RefObject<HTMLElement | null>): (to: FocusTo) => void {
  const want = useRef<FocusTo | undefined>(undefined);
  const find = useCallback((to: FocusTo): HTMLElement | undefined => {
    const base: ParentNode = root?.current ?? document;
    const scope = to.row === undefined ? base
      : [...base.querySelectorAll<HTMLElement>(`[data-testid="${to.rowTestid ?? ""}"]`)].find((e) => e.dataset[to.rowAttr ?? "name"] === to.row);
    const sel = `[data-testid="${to.testid}"]`;
    const el = scope instanceof HTMLElement && scope.matches(sel) ? scope : scope?.querySelector<HTMLElement>(sel);
    return el && el.isConnected && !el.matches(":disabled") ? el : undefined;
  }, [root]);
  // One try: true once the request is settled (focus moved, or the owner is on another control), false to try again later.
  const attempt = useCallback((): boolean => {
    const to = want.current;
    if (!to) return true;
    const el = find(to);
    if (!el) return false; // not shown yet (still busy): try again after the next render or frame
    want.current = undefined;
    if (!lost(el)) return true;
    el.focus();
    // #282 [automapal-orcie-fe-2]: a later commit can still drop the focus just moved (the row re-drawn or moved by a list
    // update): for a few frames, focus that fell back to the page goes to the target again.
    guard(to, find);
    return true;
  }, [find]);
  useEffect(() => {
    if (attempt()) return;
    // #282 [automapal-orcie-fe-2]: the target can come in with a render of a child only (this effect doesn't run then), so
    // keep looking for a few frames too (release 24976e8: focus stayed off the switch for 10 s).
    let n = 0;
    let id = 0;
    const next = () => { if (!attempt() && ++n < RETRY_FRAMES) id = requestAnimationFrame(next); };
    id = requestAnimationFrame(next);
    return () => cancelAnimationFrame(id);
  });
  // #287 [automapal-orcie-fe-3]: the same function every render, so callbacks built on it can sit in effect deps.
  return useCallback((to: FocusTo) => { want.current = to; }, []);
}

const RETRY_FRAMES = 30;
const GUARD_FRAMES = 10;

/**
 * Whether focus is nowhere the owner chose: on the page, on `el` already, on a control now disabled (aria-disabled too: a
 * control busy with the write that asked for the move), or on one that left the page or stopped showing. Focus on any other
 * control means the owner moved on, and it stays.
 */
function lost(el: HTMLElement): boolean {
  const now = document.activeElement;
  if (!now || now === document.body || now === el) return true;
  return !now.isConnected || now.matches(":disabled") || now.getAttribute("aria-disabled") === "true";
}

/** For a few frames: focus still on the target is watched; focus that fell to the page goes back; any other control ends it. */
function guard(to: FocusTo, find: (to: FocusTo) => HTMLElement | undefined) {
  let n = 0;
  const check = () => {
    const now = document.activeElement;
    if (!now || now === document.body || !now.isConnected) { find(to)?.focus(); return; }
    if (now.matches(`[data-testid="${to.testid}"]`) && ++n < GUARD_FRAMES) requestAnimationFrame(check);
  };
  requestAnimationFrame(check);
}
