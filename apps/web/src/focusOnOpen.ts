// #463: a page opened from the sidebar left focus on the sidebar row, so by keyboard the page itself was many Tabs away
// (Settings' language 22 at 1280). The page's title (tabindex -1) takes focus once when the page opens, so the next Tab is
// inside it. Author: automapal-orcie-fe-3.
import { useEffect, useRef } from "react";

export function useFocusOnOpen<T extends HTMLElement = HTMLHeadingElement>() {
  const ref = useRef<T>(null);
  useEffect(() => { ref.current?.focus(); }, []);
  return ref;
}

/** Whether focus was left nowhere: on the page body, or on an element that just stopped showing (a phone's list screen). */
export function focusLost(): boolean {
  const a = document.activeElement as (HTMLElement & { checkVisibility?: () => boolean }) | null;
  return !a || a === document.body || !a.isConnected || (typeof a.checkVisibility === "function" && !a.checkVisibility());
}
