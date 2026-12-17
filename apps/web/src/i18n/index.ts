// D140 (owner, the China demo): the web app's words in more than one language. A tiny t() with no dependency: one flat JSON
// catalog per locale (en.json is the source; zh-CN.json first), `{name}` placeholders filled with plain text, plurals through
// Intl.PluralRules (`{ "one": …, "other": … }`), and English for any key a catalog lacks. The choice is kept in this browser
// (localStorage: a language code, nothing sensitive) and, once the server stores it, as the person's setting.
// Design: docs/design/d140-i18n.md. Author: automapal-frontend-dev.
import { useSyncExternalStore } from "react";
import en from "./en.json";
import zhCN from "./zh-CN.json";

export const LOCALES = ["en", "zh-CN"] as const;
export type Locale = (typeof LOCALES)[number];
type Entry = string | { readonly [form: string]: string };
type Catalog = Readonly<Record<string, Entry>>;
/** Every key the app may ask for: en.json's. A key missing from en.json is a type error. */
export type TKey = keyof typeof en;
export type TVars = Readonly<Record<string, string | number>>;

const CATALOGS: Readonly<Record<Locale, Catalog>> = { en: en as Catalog, "zh-CN": zhCN as Catalog };
const STORE_KEY = "orcie.locale";
export const isLocale = (v: unknown): v is Locale => typeof v === "string" && (LOCALES as readonly string[]).includes(v);

/** The browser's own language when nothing is chosen: any zh (zh, zh-CN, zh-Hans…) reads as zh-CN, everything else as en. */
export function guessLocale(langs: readonly string[] = typeof navigator === "undefined" ? [] : navigator.languages ?? [navigator.language]): Locale {
  for (const l of langs) { if (/^zh\b/i.test(l ?? "")) return "zh-CN"; if (/^en\b/i.test(l ?? "")) return "en"; }
  return "en";
}
function stored(): Locale | undefined {
  try { const v = window.localStorage.getItem(STORE_KEY); return isLocale(v) ? v : undefined; } catch { return undefined; }
}

let current: Locale = stored() ?? guessLocale();
const listeners = new Set<() => void>();
const markDocument = () => { if (typeof document !== "undefined") document.documentElement.lang = current; };
markDocument();

export const getLocale = (): Locale => current;
/** Choose a language: every useT() re-renders, the page's lang follows, and the choice is kept in this browser. */
export function setLocale(l: Locale, opts: { keep?: boolean } = {}): void {
  if (!isLocale(l)) return;
  if (opts.keep !== false) { try { window.localStorage.setItem(STORE_KEY, l); } catch { /* storage may be unavailable */ } }
  if (l === current) return;
  current = l;
  markDocument();
  for (const f of [...listeners]) f();
}
/** The server's saved choice for this person (once it sends one) wins over the browser's guess, not over a choice made here. */
export function adoptServerLocale(l: unknown): void { if (isLocale(l) && stored() === undefined) setLocale(l, { keep: false }); }

const plural = new Map<Locale, Intl.PluralRules>();
function fill(text: string, vars?: TVars): string {
  return vars ? text.replace(/\{(\w+)\}/g, (m, k: string) => (Object.prototype.hasOwnProperty.call(vars, k) ? String(vars[k]) : m)) : text;
}
function pick(e: Entry | undefined, locale: Locale, vars?: TVars): string | undefined {
  if (e === undefined) return undefined;
  if (typeof e === "string") return e;
  const n = typeof vars?.["count"] === "number" ? vars["count"] : NaN;
  let rules = plural.get(locale);
  if (!rules) { rules = new Intl.PluralRules(locale); plural.set(locale, rules); }
  const form = Number.isFinite(n) ? rules.select(n) : "other";
  return e[form] ?? e["other"];
}
/** The words for `key` in `locale` (default: the current one), English if that catalog lacks it, the key itself as a last resort. */
export function t(key: TKey, vars?: TVars, locale: Locale = current): string {
  const own = Object.prototype.hasOwnProperty.call(CATALOGS[locale], key) ? pick(CATALOGS[locale][key], locale, vars) : undefined;
  return fill(own ?? pick(CATALOGS.en[key], "en", vars) ?? key, vars);
}

const subscribe = (f: () => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
/** In a component: `const tr = useT(); tr("signin.title.first")`. Re-renders when the language changes. */
export function useT(): (key: TKey, vars?: TVars) => string {
  const locale = useSyncExternalStore(subscribe, getLocale, getLocale);
  return (key, vars) => t(key, vars, locale);
}
export function useLocale(): Locale { return useSyncExternalStore(subscribe, getLocale, getLocale); }
/** For tests: the catalogs as loaded. */
export const catalogs = CATALOGS;
