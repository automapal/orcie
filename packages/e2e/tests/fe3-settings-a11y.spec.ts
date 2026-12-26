// [automapal-orcie-fe-3] Lead #321: the a11y pass on Settings, with #1104's checks. In English and Chinese, at 390 and
// 1280: axe finds nothing on the list or on any section, nothing scrolls sideways, and focus after each action (open, pick
// a section, Escape, and on a phone Back) is on the title or the row it belongs to, never the page body.
import { existsSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { ownServer } from "./own-server";

const LANGS = ["en", "zh-CN"] as const;
const SIZES = [[390, 844], [1280, 800]] as const;
const setLang = (page: Page, l: string) => page.addInitScript((x) => { try { localStorage.setItem("orcie.locale", x); } catch { /* storage off */ } }, l);
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** axe from a same-origin route (the page's CSP refuses other scripts); skipped when ORCIE_AXE_JS isn't there. */
async function axe(page: Page): Promise<string[] | undefined> {
  const path = process.env.ORCIE_AXE_JS;
  if (!path || !existsSync(path)) return undefined;
  await page.route("**/__axefe3st.js", (route) => route.fulfill({ path, contentType: "text/javascript" }));
  if (!(await page.evaluate(() => "axe" in window))) await page.addScriptTag({ url: "/__axefe3st.js" });
  return page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (ctx: unknown, opts: unknown) => Promise<{ violations: Array<{ id: string; nodes: Array<{ target: string[] }> }> }> } };
    const r = await w.axe.run({ include: [["[data-testid=settings-page]"]] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  });
}
async function clean(page: Page, where: string) {
  const found = await axe(page);
  if (found) expect(found, `axe ${where}`).toEqual([]);
  expect(await sideways(page), `sideways ${where}`).toBeLessThanOrEqual(0);
}

const srv = ownServer("fe3-settings-a11y");
test.describe("Settings a11y (lead #321)", () => {
  test.describe.configure({ mode: "serial", timeout: 300_000 });
  test.beforeAll(async () => { await srv.setup(); });
  test.afterAll(async () => { await srv.teardown(); });
  for (const lang of LANGS) for (const [w, h] of SIZES) test(`${lang} at ${w}px`, async ({ page }) => {
    const phone = w <= 640;
    await page.context().addCookies((await srv.owner()).cookies);
    await setLang(page, lang);
    await page.setViewportSize({ width: w, height: h });
    await page.goto(`${srv.base()}/settings`);
    const title = page.getByTestId("settings-title");
    await expect(title).toBeFocused();
    await clean(page, "list");
    const ids = await page.getByTestId("settings-nav").locator("button").evaluateAll((bs) => bs.map((b) => (b as HTMLElement).dataset.testid!));
    expect(ids.length).toBeGreaterThan(3);
    for (const id of ids) {
      const row = page.getByTestId(id);
      await row.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByTestId(`settings-section-${id.replace("settings-nav-", "")}`)).toBeVisible();
      // A phone shows the section alone, so its title takes focus; a wide screen keeps the list and the row.
      const after = phone ? title : row;
      await expect(after, `${id} picked`).toBeFocused();
      await expect(row).toHaveAttribute("aria-current", "page");
      await page.keyboard.press("Escape");
      await expect(after, `${id} Escape`).toBeFocused();
      await clean(page, id);
      if (phone) {
        await page.getByTestId("back").focus();
        await page.keyboard.press("Enter");
        await expect(page.getByTestId("settings-title-section")).toHaveCount(0);
        await expect(row, `${id} Back`).toBeFocused();
      }
    }
  });
});
