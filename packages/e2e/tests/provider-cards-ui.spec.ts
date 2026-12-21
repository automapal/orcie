import { expect, test } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { ownServer } from "./own-server";

// #473: Settings → AI providers shows one card per provider with its icon: two columns at 1280, one at 390, in en and zh-CN,
// with no sideways scroll. Screenshots go to $PROVIDER_CARDS_SHOTS (default test-results/provider-cards) for the PR.
const srv = ownServer("qa-provider-cards");
const OUT = process.env.PROVIDER_CARDS_SHOTS ?? "test-results/provider-cards";

test.describe("Provider cards (#473)", () => {
  test.beforeAll(async () => { await srv.setup(); mkdirSync(OUT, { recursive: true }); });
  test.afterAll(async () => { await srv.teardown(); });

  for (const loc of ["en", "zh-CN"] as const) for (const [width, height, cols] of [[1280, 800, 2], [390, 844, 1]] as const) {
    test(`${loc} at ${width}: ${cols} column(s), an icon on every card`, async ({ page }) => {
      const { cookies } = await srv.owner();
      await page.context().addCookies(cookies);
      await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), loc);
      await page.setViewportSize({ width, height });
      await page.goto(`${srv.base()}/settings/providers`, { waitUntil: "domcontentloaded" });
      const cards = page.locator("li.provider-row");
      await expect(cards.first()).toBeVisible();
      const n = await cards.count();
      expect(n).toBeGreaterThanOrEqual(2);
      await expect(page.locator("li.provider-row .provider-icon")).toHaveCount(n);
      const boxes = await cards.evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y) }; }));
      expect(new Set(boxes.map((b) => b.x)).size).toBe(cols);
      expect(boxes[0]!.y === boxes[1]!.y).toBe(cols === 2);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      await page.screenshot({ path: `${OUT}/providers-${loc}-${width}.png`, fullPage: true });
    });
  }
});
