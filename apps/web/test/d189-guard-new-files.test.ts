// #189 (D140): every component under src/ is either converted (CONVERTED, whose words d140-i18n checks) or listed here
// as not yet. A new component with hard-coded English fails this test until it uses t() or is added to NOT_YET on
// purpose. NOT_YET only shrinks: an entry whose words are gone fails too, so convert it and move it to CONVERTED. [automapal-orcie-fe-4]
import { globSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CONVERTED } from "../src/i18n/converted";
import { WEB_ROOT, wordsWithOwners } from "./i18n-scan";

/** Components still in hard-coded English on 2026-12-18 (main 4766f22a+), by file. "(file)" = words outside any function. */
const NOT_YET: Readonly<Record<string, readonly string[]>> = {
  "src/App.tsx": ["App"],
  "src/Password.tsx": ["ChangePassword"],
  "src/ToolCalls.tsx": ["ToolCalls"],
  "src/TwoFactor.tsx": ["VerifyScreen", "EnrollScreen"],
};

type Listed = Readonly<Record<string, readonly string[]>>;
/** Words in `files` that sit in no CONVERTED or NOT_YET function, as "file › function: word". */
export function unlisted(files: readonly string[], converted: Listed, notYet: Listed): string[] {
  return files.flatMap((f) => wordsWithOwners(f)
    .filter(({ owners }) => !owners.some((o) => (converted[f] ?? []).includes(o) || (notYet[f] ?? []).includes(o))
      && !(owners.length === 0 && (notYet[f] ?? []).includes("(file)")))
    .map(({ word, owners }) => `${f} › ${owners[0] ?? "(file)"}: ${word}`));
}
/** NOT_YET entries that no longer have any hard-coded word. */
export function stale(notYet: Listed): string[] {
  return Object.entries(notYet).flatMap(([f, fns]) => {
    const ws = wordsWithOwners(f);
    return fns.filter((fn) => !ws.some(({ owners }) => (fn === "(file)" ? owners.length === 0 : owners.includes(fn)))).map((fn) => `${f} › ${fn}`);
  });
}

const SRC = globSync("src/**/*.tsx", { cwd: WEB_ROOT }).map((f) => f.split("\\").join("/")).sort();

describe("#189 guard: no new component in hard-coded English", () => {
  it("scans the web's components", () => { expect(SRC.length).toBeGreaterThan(50); expect(SRC).toContain("src/App.tsx"); });
  it("every component with UI words is in CONVERTED or NOT_YET", () => { expect(unlisted(SRC, CONVERTED, NOT_YET)).toEqual([]); });
  it("NOT_YET only lists components that still have hard-coded words", () => { expect(stale(NOT_YET)).toEqual([]); });
  it("NOT_YET and CONVERTED don't overlap", () => {
    expect(Object.entries(NOT_YET).flatMap(([f, fns]) => fns.filter((fn) => (CONVERTED[f] ?? []).includes(fn)).map((fn) => `${f} › ${fn}`))).toEqual([]);
  });
  it("catches a new file in hard-coded English, by function (the guard itself)", () => {
    const fx = "test/fixtures/i18n-new-file.tsx";
    expect(unlisted([fx], CONVERTED, NOT_YET)).toEqual([
      `${fx} › NewPanel: aria-label="New panel"`, `${fx} › NewPanel: Brand new words`, `${fx} › Helper: More words`]);
    expect(unlisted([fx], CONVERTED, { [fx]: ["NewPanel"] })).toEqual([`${fx} › Helper: More words`]);
    expect(stale({ [fx]: ["NewPanel", "Gone"] })).toEqual([`${fx} › Gone`]);
  });
});
