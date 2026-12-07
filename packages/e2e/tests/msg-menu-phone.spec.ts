import { expect, test } from "@playwright/test";
import { CSRF, ECHO_DM, signInAsOwner } from "./helpers";

// Commander's 0.0.117 screen review: at 390 a message's "Copy text / Copy link" stayed open over the first message right
// after a room opened from the sidebar. A phone keeps :hover on whatever lands under the finger, so on a touch screen a
// message's actions open on a long-press only (unit-tested in timeline.test.tsx), never from a tap elsewhere.
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test("at 390 on a touch screen, opening a room from the sidebar leaves every message's actions closed", async ({ page }) => {
  const session = await signInAsOwner(page.request);
  const r = await page.request.post(`/api/conversations/${ECHO_DM}/messages`, { data: { text: "menu check", clientMessageId: `menu-${Date.now()}` }, headers: { [CSRF]: session.csrfToken } });
  expect(r.ok()).toBe(true);
  await page.goto("/");
  expect(await page.evaluate(() => matchMedia("(hover: none)").matches)).toBe(true);
  await page.locator(`[data-testid="conversation-item"][data-id="${ECHO_DM}"]`).tap();
  await expect(page.getByTestId("message").first()).toBeVisible();
  const shown = await page.$$eval(".post-tools", (els) => els.filter((e) => getComputedStyle(e).opacity !== "0").length);
  expect(shown).toBe(0);
  // A tap on a message itself doesn't open them either; only a long-press does.
  await page.getByTestId("message").first().tap();
  expect(await page.$$eval(".post-tools", (els) => els.filter((e) => getComputedStyle(e).opacity !== "0").length)).toBe(0);
  await page.screenshot({ path: test.info().outputPath("msg-menu-390.png") });
});
