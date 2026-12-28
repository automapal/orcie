// #196 [automapal-orcie-frontend]: the Audit log page by keyboard at 390 and 1280 in en and zh-CN, with axe (when ORCIE_AXE points
// at axe.min.js) after each action: the page opening, a filter with rows, a filter with none, Load older, and the Tool calls tab.
// Focus stays on the control that was used, nothing scrolls sideways, and what the list now shows is said in a polite status.
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { ownServer } from "./own-server";
// Reduced motion: axe reads colours, and a tab mid-way through its .12s background fade reads as a contrast failure.
test.use({ bypassCSP: true, reducedMotion: "reduce" });
const AXE = process.env.ORCIE_AXE ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
const focusedId = (page: Page) => page.evaluate(() => { const e = document.activeElement as HTMLElement | null; return !e || e === document.body ? "BODY" : e.dataset.testid ?? e.tagName; });
async function check(page: Page, label: string, focus?: string) {
  if (focus) await expect.poll(() => focusedId(page), { message: `${label}: focus` }).toBe(focus);
  // Overflow and axe are read until they hold: one read raced the list's re-render under release load [automapal-orcie-be-3].
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), { message: `${label}: overflow` }).toBeLessThanOrEqual(0);
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  await expect(async () => {
  const v = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[]; html: string }[] }[] }> } };
    const r = await w.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ") + " " + n.html.slice(0, 120)).join(" | ")}`);
  });
  expect(v, `${label}: axe`).toEqual([]);
  }).toPass({ timeout: 15_000 });
}
const size = (w: number) => ({ width: w, height: w === 390 ? 844 : 800 });
// PR 136 / #480 [automapal-orcie-fe-2]: the areas are one Show drop-down; picking one by keyboard keeps focus on it.
const pick = async (page: Page, area: string) => { const show = page.getByTestId("audit-filter"); await show.focus(); await show.selectOption(area); await expect(show).toHaveValue(area); await expect(show).toBeFocused(); };

const srv = ownServer("a11y-196-audit");
test.describe("#196 Audit log", () => {
test.describe.configure({ mode: "serial" });
test.beforeAll(async () => {
  await srv.setup();
  // More than one page (100) of room changes, so Load older shows under the Rooms filter.
  const { request, csrf } = await srv.owner();
  const r = await request.post(`${srv.base()}/api/rooms`, { data: { title: "audit 196 room", agentIds: ["echo"] }, headers: { "x-csrf-token": csrf } });
  expect(r.ok(), await r.text()).toBe(true);
  const { id } = (await r.json()) as { id: string };
  for (let i = 0; i < 101; i++) {
    const p = await request.patch(`${srv.base()}/api/rooms/${id}`, { data: { title: `audit 196 room ${i}` }, headers: { "x-csrf-token": csrf } });
    expect(p.ok(), await p.text()).toBe(true);
  }
});
test.afterAll(async () => { await srv.teardown(); });

for (const w of [390, 1280]) for (const lang of ["en", "zh-CN"]) {
  test(`Audit log at ${w}, ${lang}`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.context().addCookies((await srv.owner()).cookies);
    await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), lang);
    await page.setViewportSize(size(w));
    await page.goto(`${srv.base()}/audit`);
    await expect(page.locator("html")).toHaveAttribute("lang", lang);
    await expect(page.getByTestId("audit-row").first()).toBeVisible();
    const status = page.getByTestId("audit-status");
    await expect(status).toHaveAttribute("role", "status");
    await expect(status).toHaveText(/\d/);
    await check(page, `${w} ${lang} open`, "audit-title");

    // A filter with rows: focus stays on it, and the status says how many are shown.
    await pick(page, "room.");
    await expect(page.getByTestId("audit-more")).toBeVisible();
    await expect(status).toHaveText(/100/);
    await check(page, `${w} ${lang} rooms`, "audit-filter");

    // Load older: the status counts the rows now shown.
    const more = page.getByTestId("audit-more");
    await more.focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => page.getByTestId("audit-row").count()).toBeGreaterThan(100);
    await expect(status).not.toHaveText(/^\D*100\D*$/);
    await check(page, `${w} ${lang} older`);

    // A filter with nothing: the empty line is what the status says; focus stays on the filter.
    await pick(page, "browser.");
    await expect(page.getByTestId("audit-empty")).toBeVisible();
    await expect(status).toHaveText((await page.getByTestId("audit-empty").textContent())!);
    await check(page, `${w} ${lang} empty`, "audit-filter");

    // Tool calls tab, by arrow key.
    const tabs = page.getByRole("tab");
    if (await tabs.count()) {
      await page.getByTestId("audit-tab-changes").focus();
      await page.keyboard.press("ArrowRight");
      await check(page, `${w} ${lang} calls`, "audit-tab-calls");
      await page.keyboard.press("ArrowLeft");
      await check(page, `${w} ${lang} changes again`, "audit-tab-changes");
    }
  });
}
});
