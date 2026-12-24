import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { ownServer } from "./own-server";

// #297 [automapal-orcie-fe-2]: Settings → Safety and Settings → Account & sign-in by keyboard, at 1280 and 390, in English and
// 简体中文. The turn-on confirms (relaxed mode, host agents) take focus on Cancel, Escape closes them with focus back on the switch,
// both buttons are described by the risk line, and nothing scrolls sideways. Nothing is turned on here, but the server is its own
// (as in safety-switch-focus-ui) so a failure part way can't leave relaxed mode on for other specs.
// The repo has no axe-core. If ORCIE_AXE names an axe.min.js file, each step is also checked with axe (WCAG 2.2 AA plus best
// practice) and must have 0 violations.
test.use({ bypassCSP: true });
const AXE = process.env.ORCIE_AXE && existsSync(process.env.ORCIE_AXE) ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
async function axeClean(page: Page, label: string) {
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
    // The sidebar's Needs button is #919's, not this section's.
    const r = await w.axe.run({ exclude: [['[data-testid="open-needs"]']] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  });
  expect(v, label).toEqual([]);
}
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

const SWITCHES = [
  { sw: "safety-relaxed", confirm: "safety-confirm" },
  { sw: "host-agents-switch", confirm: "host-agents-confirm" },
] as const;

const srv = ownServer("p297-safety-account-a11y");
test.describe("Settings → Safety + Account a11y (#297)", () => {
  test.describe.configure({ mode: "serial" });
  test.beforeAll(async () => { await srv.setup(); });
  test.afterAll(async () => { await srv.teardown(); });

  for (const loc of ["en", "zh-CN"] as const) for (const [width, height] of [[1280, 800], [390, 844]] as const) {
    test(`Safety confirms by keyboard in ${loc} at ${width}`, async ({ page }) => {
      const { cookies } = await srv.owner();
      await page.context().addCookies(cookies);
      await page.addInitScript((l) => { try { localStorage.setItem("orcie.locale", l); } catch { /* none */ } }, loc);
      await page.setViewportSize({ width, height });
      await page.goto(`${srv.base()}/settings/safety`);
      for (const s of SWITCHES) await expect(page.getByTestId(s.sw)).not.toBeChecked();
      await axeClean(page, "safety");
      expect(await sideways(page)).toBe(0);

      for (const s of SWITCHES) {
        const sw = page.getByTestId(s.sw), card = page.getByTestId(s.confirm);
        const no = page.getByTestId(`${s.confirm}-no`), yes = page.getByTestId(`${s.confirm}-yes`);
        await sw.focus();
        await page.keyboard.press("Space");
        await expect(card).toBeVisible();
        await expect(no, `${s.sw}: the confirm takes focus on Cancel`).toBeFocused();
        for (const b of [no, yes]) {
          const id = await b.getAttribute("aria-describedby");
          expect(id, `${s.sw}: described by the risk line`).toBeTruthy();
          await expect(card.locator(`[id="${id}"]`)).not.toBeEmpty();
        }
        await axeClean(page, `${s.sw} confirm`);
        expect(await sideways(page), `${s.sw} confirm`).toBe(0);
        await page.keyboard.press("Escape");
        await expect(card).toHaveCount(0);
        await expect(sw).toBeFocused();
        await expect(sw).not.toBeChecked();
      }
    });

    test(`Account & sign-in in ${loc} at ${width}`, async ({ page }) => {
      const { cookies } = await srv.owner();
      await page.context().addCookies(cookies);
      await page.addInitScript((l) => { try { localStorage.setItem("orcie.locale", l); } catch { /* none */ } }, loc);
      await page.setViewportSize({ width, height });
      await page.goto(`${srv.base()}/settings/account`);
      // A local owner has no Google account lines; the language picker and the Google part (Link, or how to set it up) show.
      await expect(page.getByTestId("settings-language")).toBeVisible();
      await expect(page.getByTestId("google-link").or(page.getByTestId("google-status")).or(page.getByTestId("google-unlink"))).toBeVisible();
      await axeClean(page, "account");
      expect(await sideways(page)).toBe(0);
    });
  }
});
