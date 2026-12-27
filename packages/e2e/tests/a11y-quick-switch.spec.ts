import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// Board #232 a11y pass [automapal-orcie-fe]: the Ctrl+K quick switcher at 1280 and 390, in English and 简体中文, by keyboard.
// axe finds nothing with the list full and with nothing matching; the listbox holds options only and "nothing matches" is a
// status line; Escape puts focus back on the control that opened it; choosing a result leaves focus on the page, not lost to
// <body>; on a phone each result is at least 44 px tall and nothing scrolls sideways. If ORCIE_AXE names an axe.min.js file,
// each step is checked with axe (WCAG 2.2 AA plus best practice).
test.use({ bypassCSP: true });
const AXE = process.env.ORCIE_AXE && existsSync(process.env.ORCIE_AXE) ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
async function axeClean(page: Page, label: string) {
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
    const r = await w.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  });
  expect(v, label).toEqual([]);
}
const focused = (page: Page) => page.evaluate(() => { const e = document.activeElement as HTMLElement | null; return e?.dataset.testid ?? e?.tagName.toLowerCase(); });
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

for (const w of [1280, 390]) for (const lang of ["en", "zh-CN"]) {
  test(`quick switcher by keyboard at ${w}, ${lang}`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), lang);
    await page.setViewportSize({ width: w, height: w === 390 ? 844 : 800 });
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute("lang", lang);
    const opener = page.getByTestId("tools-more");
    await expect(opener).toBeVisible();
    await page.waitForLoadState("load");
    await page.waitForTimeout(800); // the shortcut is bound once the app has loaded its conversations

    // Open from a known control; the field has focus, a name, and the list is open.
    await opener.focus();
    await page.keyboard.press("Control+k");
    const field = page.getByTestId("quick-switch-input");
    await expect(field).toBeFocused();
    await expect(field).toHaveAccessibleName(/./);
    await expect(field).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByTestId("quick-switch-option").first()).toBeVisible();
    expect(await overflow(page), "sideways scroll").toBeLessThanOrEqual(0);
    if (w === 390) for (const h of await page.getByTestId("quick-switch-option").evaluateAll((els) => els.slice(0, 5).map((e) => e.getBoundingClientRect().height))) expect(h, "result height").toBeGreaterThanOrEqual(44);
    // Each option's spoken name has separators between its parts and ends with its kind word, not the spans run together. [automapal-orcie-fe-4]
    const sep = lang === "zh-CN" ? "，" : ", ";
    const opts = page.getByTestId("quick-switch-option");
    for (let k = 0; k < Math.min(5, await opts.count()); k++) {
      await expect(opts.nth(k), "option name has separators").toHaveAccessibleName(new RegExp(sep));
      await expect(opts.nth(k), "option name has no empty part").not.toHaveAccessibleName(new RegExp(`^${sep}|${sep}\\s*${sep}|${sep}$`));
    }
    await axeClean(page, `${w} ${lang} open`);

    // Nothing matches: said in the status line, the list is closed, and the listbox holds options only.
    await page.keyboard.type("zzqqxx");
    await expect(page.getByTestId("quick-switch-status")).toHaveText(/zzqqxx/);
    await expect(field).toHaveAttribute("aria-expanded", "false");
    expect(await page.locator("#quick-switch-list > :not([role=option])").count()).toBe(0);
    await axeClean(page, `${w} ${lang} none`);

    // Escape closes and puts focus back on the opener.
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("quick-switch")).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("tools-more");

    // Choosing a result by keyboard opens it; focus is somewhere on the page, not lost to <body>.
    await opener.focus();
    await page.keyboard.press("Control+k");
    await expect(field).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("quick-switch")).toHaveCount(0);
    await page.waitForTimeout(1200);
    expect(await focused(page), "focus after choosing").not.toBe("body");
    expect(await overflow(page), "sideways scroll after choosing").toBeLessThanOrEqual(0);
  });
}
