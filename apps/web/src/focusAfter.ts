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
  // [automapal-orcie-be-2] The control focus was put on. The early effect above can focus a `to` that a later commit takes out
  // of the page (Delete of the last password: the toolbar's Add goes, the empty list's Add comes), and focus falls to the page.
  // So `want` is kept while focus stays on that control: if it goes and focus fell with it, focus goes to the `to` shown now; if
  // the owner moved focus on, it is left alone.
  // #355 [automapal-orcie-be-2]: a commit that still shows that control is not the end. Under load one more commit of the old
  // page (the toolbar still there) can come before the one that empties the list; ending there left focus on the page in zh-CN.
  // It ends when the owner presses a key or the pointer (see the listeners below), or moves focus on.
  const placed = useRef<HTMLElement | null>(null);
  const end = useCallback(() => { want.current = undefined; spared.current = false; from.current = null; placed.current = null; }, []);
  useEffect(() => {
    const owner = () => { if (placed.current) end(); };
    document.addEventListener("keydown", owner, true);
    document.addEventListener("pointerdown", owner, true);
    return () => { document.removeEventListener("keydown", owner, true); document.removeEventListener("pointerdown", owner, true); };
  }, [end]);
  useEffect(() => {
    const to = want.current;
    if (!to) return;
    const put = placed.current;
    if (put) {
      const now = document.activeElement;
      const gone = !put.isConnected || put.matches(":disabled") || put.closest("[hidden]") !== null;
      if (!gone && now === put) return; // still where it was put: keep `want` for the commit that may take it out
      const fell = gone && (!now || now === document.body || now === put);
      placed.current = null;
      if (!fell) { end(); return; }
    }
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
      if (spared.current) end(); else spared.current = true;
      return;
    }
    spared.current = false; from.current = null;
    el.focus();
    placed.current = el; // `want` stays for one more commit (see `placed`)
  });
  // #287 [automapal-orcie-fe-3]: the same function every render, so callbacks built on it can sit in effect deps.
  return useCallback((to: FocusTo) => {
    want.current = to; spared.current = false; placed.current = null;
    const now = document.activeElement;
    from.current = now?.getAttribute("aria-disabled") === "true" ? now : null;
  }, []);
}
