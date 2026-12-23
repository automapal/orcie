// Lead #46: the D140 guards scan components (.tsx). Plain .ts files that build words for the screen (agentInfo.ts's
// "1 CPU, 2 GB memory" was one) slipped through, so English stayed on Chinese screens. This scans every src/**/*.ts outside
// src/i18n for a string or template literal that reads as English words. A hit fails unless it is passed to t(), is an
// Error's or console's message, or is listed in INTERNAL below (words that never reach the screen: request reasons,
// codes, log lines). INTERNAL entries must still exist, so the list can't go stale. Author: automapal-orcie-fe-3.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = join(__dirname, "../../src");

/** Words in plain .ts files that never reach the screen, by file. Keep the reason next to each. */
const INTERNAL: Record<string, readonly string[]> = {
  "api.ts": ["orcie update"], // a command the owner types; commands are never translated
  "notEncrypted.ts": ["orcie status"], // #671: a command the owner types; shown with its server form through bothText
  "send.ts": ["signed out"], // the outbox's reason code; unsentReason() turns codes into catalog words
  "themes.ts": ["(prefers-color-scheme: dark)"], // a CSS media query
  "motion.ts": ["(prefers-reduced-motion: reduce)"], // a CSS media query
  "modalFocus.ts": ["a[href], button, input, select, textarea, summary, [tabindex], [contenteditable=true]"], // a CSS selector (Tab stops)
};

const LITERAL = /"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`/g;
/** English words: two words with a space, at least one of them lowercase and 3+ letters (so "Orcie", "GB" or "CPU" alone pass). */
const WORDS = /[A-Za-z]{2,}[,.;:!?']?\s+[a-z]{3,}|[a-z]{3,}[,.;:!?']?\s+[A-Za-z]{2,}/;
/** Contexts whose words are for developers, not the screen. */
const DEV_CONTEXT = /(\bnew \w*Error\(|\bsuper\(|\bthrow |\bconsole\.\w+\(|\bt\(|\btr\(|\bimport\b.*\bfrom |\brequire\()\s*$/;

function tsFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return n === "i18n" ? [] : tsFiles(p);
    return n.endsWith(".ts") && !n.endsWith(".d.ts") ? [p] : [];
  });
}

/** Comments become blank (newlines kept, so line numbers hold); then each literal is checked with what comes before it. */
export function englishLiterals(source: string): { line: number; text: string }[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " ")).replace(/(^|[^:"'`\\])\/\/[^\n]*/gm, "$1");
  const out: { line: number; text: string }[] = [];
  for (const m of code.matchAll(LITERAL)) {
    const raw = m[1] ?? m[2] ?? m[3] ?? "";
    const line = code.slice(0, m.index).split("\n").length;
    // A template's ${...} parts are code: their own literals ("development build" in a ternary) are checked too.
    if (m[3] !== undefined) for (const e of raw.matchAll(/\$\{([^}]*)\}/g)) for (const h of englishLiterals(e[1]!)) out.push({ line: line + h.line - 1, text: h.text });
    const text = raw.replace(/\$\{[^}]*\}/g, " ").replace(/\\n/g, " ").trim();
    if (!WORDS.test(text)) continue;
    if (DEV_CONTEXT.test(code.slice(Math.max(0, m.index - 60), m.index))) continue;
    out.push({ line, text });
  }
  return out;
}

describe("D140 guard for plain .ts files", () => {
  it("no English words for the screen outside the catalogs", () => {
    const found = tsFiles(SRC).flatMap((f) => {
      const rel = relative(SRC, f);
      const allowed = INTERNAL[rel] ?? [];
      return englishLiterals(readFileSync(f, "utf8")).filter((h) => !allowed.includes(h.text)).map((h) => `${rel}:${h.line} "${h.text}"`);
    });
    expect(found, "put these words in en.json/zh-CN.json and use t(), or, if they never reach the screen, list them in INTERNAL with why").toEqual([]);
  });

  it("every INTERNAL entry still exists (the list can't go stale)", () => {
    const stale = Object.entries(INTERNAL).flatMap(([rel, words]) => {
      const there = englishLiterals(readFileSync(join(SRC, rel), "utf8")).map((h) => h.text);
      return words.filter((w) => !there.includes(w)).map((w) => `${rel} "${w}"`);
    });
    expect(stale).toEqual([]);
  });

  it("catches English in a .ts file and lets t(), errors and comments through (the guard itself)", () => {
    const sample = [
      'export const line = (n: number) => `${n} GB memory used`;',
      'export const shown = "Not connected yet";',
      'const k = t("res.line", { cpu: "x" });',
      'if (bad) throw new Error("invalid agent id");',
      '// a comment with words in it',
      'const code = "not_found"; const one = "Orcie";',
      'export const v = (x: string) => `Orcie ${x === "dev" ? "development build" : x}`;',
    ].join("\n");
    expect(englishLiterals(sample).map((h) => h.text)).toEqual(["GB memory used", "Not connected yet", "development build"]);
  });
});
