import { expect, test } from "@playwright/test";
import { CSRF, signInAsOwner } from "./helpers";

// Phone sweep (#24): on Tasks at 390 px, a task whose details hold a long link wraps inside its card. Before the fix the
// details line ran past the card's right edge and was cut off by the screen. Author: automapal-orcie-fe-3.
test.use({ viewport: { width: 390, height: 844 } });

const LINK = "https://example.com/a/very/long/path/that/does/not/break/anywhere/at/all/0123456789abcdef";

for (const scheme of ["light", "dark"] as const) {
  test(`a long link in a task's details stays inside its card at 390 px (${scheme})`, async ({ page }) => {
    const s = await signInAsOwner(page.request);
    const title = `Phone check ${scheme} ${Date.now()}`;
    const made = await page.request.post("/api/tasks", { data: { agentId: "echo", title, text: `Details: ${LINK}` }, headers: { [CSRF]: s.csrfToken } });
    expect(made.ok(), await made.text()).toBe(true);
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto("/tasks");
    const row = page.getByTestId("task-row").filter({ hasText: title });
    const details = row.locator(".task-text");
    await expect(details).toHaveText(`Details: ${LINK}`);
    const fit = await details.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
    expect(fit.scroll, "the details line wraps instead of running past its box").toBeLessThanOrEqual(fit.client + 1);
    const card = (await row.boundingBox())!, text = (await details.boundingBox())!;
    expect(text.x + text.width).toBeLessThanOrEqual(card.x + card.width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.screenshot({ path: test.info().outputPath(`tasks-390-${scheme}.png`), fullPage: true });
  });
}
