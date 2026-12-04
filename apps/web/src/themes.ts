// Sidebar colour themes (U1), adapted from the earlier Orcie client (D38): the same eight palettes, applied as a
// data-theme attribute on <html> so the stylesheet does the rest (no inline styles, CSP 'self').
export const THEMES = [
  { id: "aubergine", name: "Aubergine" },
  { id: "ocean", name: "Ocean" },
  { id: "monument", name: "Monument" },
  { id: "forest", name: "Forest" },
  { id: "berry", name: "Berry" },
  { id: "indigo", name: "Indigo" },
  { id: "graphite", name: "Graphite" },
  { id: "hoth", name: "Hoth (light)" },
] as const;
export type ThemeId = (typeof THEMES)[number]["id"];
const KEY = "orcie.theme";
const DEFAULT: ThemeId = "aubergine";

function isTheme(v: unknown): v is ThemeId { return THEMES.some((t) => t.id === v); }

/** The saved theme, else graphite in a dark system theme, else the default. */
export function savedTheme(): ThemeId {
  try { const v = window.localStorage.getItem(KEY); if (isTheme(v)) return v; } catch { /* storage may be unavailable */ }
  try { if (window.matchMedia?.("(prefers-color-scheme: dark)").matches) return "graphite"; } catch { /* no matchMedia */ }
  return DEFAULT;
}

export function applyTheme(t: ThemeId, save = false): void {
  if (t === DEFAULT) delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t;
  if (save) { try { window.localStorage.setItem(KEY, t); } catch { /* storage may be unavailable */ } }
}
