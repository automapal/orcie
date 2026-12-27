/**
 * #232 [automapal-orcie-frontend]: after a control hides or disables itself (Pause all, Resume, Update now), focus goes to the
 * first enabled, shown match of `selectors` (in order) once React has painted the change. Focus the owner already moved to another live control is left alone.
 * A timer rather than an effect, so it still runs when the component that asked has unmounted (the phone drain banner does).
 */
export function focusSoon(selectors: readonly string[]): void {
  setTimeout(() => {
    const now = document.activeElement as HTMLElement | null;
    if (now && now !== document.body && now.isConnected && !now.matches(":disabled") && !now.closest("[hidden], [inert]")) return;
    for (const el of selectors.flatMap((sel) => [...document.querySelectorAll<HTMLElement>(sel)])) {
      if (el.matches(":disabled") || el.closest("[hidden], [inert]")) continue;
      el.focus(); // a target that is not shown (display: none, e.g. the sidebar beside an open chat on a phone) does not take focus
      if (document.activeElement === el) return;
    }
  }, 0);
}

