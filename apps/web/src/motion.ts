// #463: the system's Reduce motion setting, for the motion CSS can't reach (a scripted smooth scroll). Author: automapal-orcie-fe-3.
export function reducedMotion(): boolean {
  try { return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true; } catch { return false; }
}
