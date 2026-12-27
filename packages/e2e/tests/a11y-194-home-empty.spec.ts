// #194 [automapal-orcie-frontend]: Home's empty states, by keyboard at 390 and 1280 in en and zh-CN: a fresh owner's Get
// started checklist and the sidebar's empty lines and a search that finds nothing (on a phone the sidebar is Home, and its "Get started" row opens the
// checklist), and a member with nothing shared yet. Focus lands on the checklist title and comes back to the row, every step's
// button is reached by Tab, nothing scrolls sideways, and axe (when ORCIE_AXE points at axe.min.js) finds nothing.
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
const size = (w: number) => ({ width: w, height: w === 390 ? 844 : 800 });

const srv = ownServer("a11y-194-home-empty");
test.describe("#194 Home empty states", () => {
test.describe.configure({ mode: "serial" });
test.beforeAll(async () => { await srv.setup(); });
test.afterAll(async () => { await srv.teardown(); });

for (const w of [390, 1280]) for (const lang of ["en", "zh-CN"]) {
  test(`fresh owner's Home at ${w}, ${lang}`, async ({ page }) => {
    await page.context().addCookies((await srv.owner()).cookies);
    await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), lang);
    await page.setViewportSize(size(w));
    await page.goto(`${srv.base()}/`);
    await expect(page.locator("html")).toHaveAttribute("lang", lang);
    if (w === 390) {
      // The sidebar is Home: its empty lines and the "Get started" row.
      const row = page.getByTestId("gs-phone");
      await expect(row).toBeVisible();
      await check(page, `${w} ${lang} sidebar`);
      await row.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByTestId("get-started")).toBeVisible();
      await check(page, `${w} ${lang} checklist`, "gs-title");
    } else {
      await expect(page.getByTestId("get-started")).toBeVisible();
      await check(page, `${w} ${lang} home`);
    }
    // Every step not done has a button, and Tab reaches each in order.
    const actions = await page.getByTestId("get-started").locator("button.gs-action").evaluateAll((bs) => bs.map((b) => (b as HTMLElement).dataset.testid!));
    expect(actions.length).toBeGreaterThan(0);
    for (const id of actions) {
      const b = await page.getByTestId(id).boundingBox();
      expect(Math.min(b!.width, b!.height), `${id} size`).toBeGreaterThanOrEqual(24);
    }
    await page.getByTestId(actions[0]!).focus();
    for (const id of actions.slice(1)) { await page.keyboard.press("Tab"); expect(await focusedId(page), `tab to ${id}`).toBe(id); }
    if (w === 390) {
      await page.getByTestId("back").focus();
      await page.keyboard.press("Enter");
      await check(page, `${w} ${lang} back`, "gs-phone");
    }
    // A search that finds nothing is said once, politely; focus stays in the box.
    const search = page.getByTestId("sidebar-search");
    await search.focus();
    await page.keyboard.type("zzzq");
    await expect(page.getByTestId("sidebar-search-status")).toHaveText(/./);
    await expect(page.getByTestId("sidebar-search-status")).toHaveAttribute("role", "status");
    await check(page, `${w} ${lang} no matches`, "sidebar-search");
  });
}

for (const w of [390, 1280]) for (const lang of ["en", "zh-CN"]) {
  test(`member with nothing shared at ${w}, ${lang}`, async ({ page, browser }) => {
    await page.context().addCookies((await srv.owner()).cookies);
    await page.setViewportSize(size(1280));
    await page.goto(`${srv.base()}/people`);
    const links = page.getByTestId("invite-links");
    await links.getByTestId("link-new").click();
    await links.getByTestId("access-role-member").click();
    await links.getByTestId("link-create").click();
    const path = new URL(await links.getByTestId("link-url").inputValue()).pathname;
    const ctx = await browser.newContext({ viewport: size(w) });
    const m = await ctx.newPage();
    await m.addInitScript((l) => localStorage.setItem("orcie.locale", l), lang);
    await m.goto(`${srv.base()}${path}`);
    await m.getByTestId("join-password-email").fill(`m${w}${lang}@example.test`);
    await m.getByTestId("join-password-password").fill("member long password");
    await m.getByTestId("join-password-submit").click();
    await expect(m.getByTestId("section-rooms")).toBeVisible();
    await expect(m.locator("html")).toHaveAttribute("lang", lang);
    if (w === 1280) await expect(m.getByTestId("member-landing")).toBeVisible();
    await expect(m.getByTestId("section-agent-chats")).toHaveCount(0);
    await check(m, `member ${w} ${lang}`);
    await ctx.close();
  });
}
});
