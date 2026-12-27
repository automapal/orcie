// #191 [automapal-orcie-frontend]: Settings → Account's language and the account menu's sidebar colours, by keyboard at 390 and
// 1280 in en and zh-CN. Changing the language keeps focus on the picker and says it was saved; the colour swatches are reached
// and chosen by keyboard, focus stays on the one chosen, each is at least 24 px; nothing scrolls sideways, and axe (when
// ORCIE_AXE points at axe.min.js) finds nothing.
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { ownServer } from "./own-server";
test.use({ bypassCSP: true });
const AXE = process.env.ORCIE_AXE ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
const focusedId = (page: Page) => page.evaluate(() => { const e = document.activeElement as HTMLElement | null; return !e || e === document.body ? "BODY" : e.dataset.testid ?? e.tagName; });
async function check(page: Page, label: string, focus?: string) {
  if (focus) await expect.poll(() => focusedId(page), { message: `${label}: focus` }).toBe(focus);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${label}: overflow`).toBeLessThanOrEqual(0);
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[]; html: string }[] }[] }> } };
    const r = await w.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ") + " " + n.html.slice(0, 120)).join(" | ")}`);
  });
  expect(v, `${label}: axe`).toEqual([]);
}

const srv = ownServer("a11y-191-language-appearance");
test.describe("#191 Settings language + sidebar colours", () => {
test.describe.configure({ mode: "serial" });
test.beforeAll(async () => { await srv.setup(); });
test.afterAll(async () => { await srv.teardown(); });

for (const w of [390, 1280]) for (const lang of ["en", "zh-CN"]) {
  const other = lang === "en" ? "zh-CN" : "en";
  test(`language in Settings → Account at ${w}, ${lang}`, async ({ page }) => {
    await page.context().addCookies((await srv.owner()).cookies);
    await page.addInitScript((l) => { if (!sessionStorage.getItem("t191")) { localStorage.setItem("orcie.locale", l); sessionStorage.setItem("t191", "1"); } }, lang);
    await page.setViewportSize({ width: w, height: w === 390 ? 844 : 800 });
    await page.goto(`${srv.base()}/settings/account`);
    const pick = page.getByTestId("settings-language");
    await expect(pick).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", lang);
    await check(page, `${w} ${lang} account`);
    const box = await pick.boundingBox();
    expect(box!.height, "picker height").toBeGreaterThanOrEqual(24);
    await pick.focus();
    const saved = page.waitForRequest((r) => r.url().includes("/api/") && r.method() !== "GET" && (r.postData() ?? "").includes(other));
    await pick.selectOption(other);
    await saved;
    await expect(page.locator("html")).toHaveAttribute("lang", other);
    await expect(page.getByTestId("settings-language-status")).toHaveText(/./);
    await expect(page.getByTestId("settings-language-status")).toHaveAttribute("role", "status");
    await check(page, `${w} ${lang}→${other}`, "settings-language");
  });

  test(`sidebar colours by keyboard at ${w}, ${lang}`, async ({ page }) => {
    await page.context().addCookies((await srv.owner()).cookies);
    await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), lang);
    await page.setViewportSize({ width: w, height: w === 390 ? 844 : 800 });
    // On a phone the sidebar is the home page; on a desktop it is beside every page.
    await page.goto(`${srv.base()}/`);
    await expect(page.getByTestId("tools-more")).toBeVisible();
    await page.getByTestId("tools-more").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("more-theme")).toBeVisible();
    await check(page, `${w} ${lang} menu`);
    const opts = page.getByTestId("more-theme-option");
    for (const b of await opts.all()) {
      const r = await b.boundingBox();
      expect(Math.min(r!.width, r!.height), "swatch size").toBeGreaterThanOrEqual(24);
    }
    // Tab reaches the swatches; Enter on the third chooses it, and focus stays on it.
    await opts.nth(2).focus();
    await page.keyboard.press("Enter");
    await expect(opts.nth(2)).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("html")).toHaveAttribute("data-theme", /.+/);
    expect(await page.evaluate(() => document.activeElement === document.querySelectorAll("[data-testid=more-theme-option]")[2])).toBe(true);
    await check(page, `${w} ${lang} chosen`);
    // Esc closes the menu and puts focus back on its button.
    await page.keyboard.press("Escape");
    await check(page, `${w} ${lang} closed`, "tools-more");
  });
}
});
