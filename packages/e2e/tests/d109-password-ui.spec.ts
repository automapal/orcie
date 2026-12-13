import { expect, test, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// D109 on the page, against the real routes (slice 1 + option B): the owner makes a single-use invite link, a stranger joins
// with an email and password (no Google), changes it from the Account menu, the owner makes a one-time reset link on People,
// the member sets a new password there and signs in with it from the signed-out page. At 390 and 1280.
const noOverflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const tall = async (p: Page, ids: string[]) => { for (const id of ids) expect((await p.getByTestId(id).boundingBox())!.height, id).toBeGreaterThanOrEqual(44); };

for (const w of [390, 1280]) {
  test(`join with a password, change it, reset it and sign in at ${w}`, async ({ page, browser, baseURL }) => {
    const size = { width: w, height: w === 390 ? 844 : 800 };
    const email = `pw${w}-${Date.now()}@example.test`;
    const first = "first long password one", second = "second long password two", third = "third long password three";
    await signInAsOwner(page.request);
    await page.setViewportSize(size);
    await page.goto("/people");
    const links = page.getByTestId("invite-links");
    await links.getByTestId("link-new").click();
    await links.getByTestId("link-create").click();
    const path = new URL(await links.getByTestId("link-url").inputValue()).pathname;
    await links.getByTestId("link-done").click();

    // A stranger joins with a password.
    const ctx = await browser.newContext({ baseURL, viewport: size });
    const m = await ctx.newPage();
    await m.goto(path);
    await expect(m.getByTestId("join-password-form")).toBeVisible();
    await m.getByTestId("join-password-email").fill(email);
    await m.getByTestId("join-password-password").fill("too short");
    await m.getByTestId("join-password-submit").click();
    await expect(m.getByTestId("join-password-error")).toContainText("at least 12");
    await tall(m, ["join-password-email", "join-password-password", "join-password-submit", "join-google"]);
    expect(await noOverflow(m)).toBe(0);
    await m.screenshot({ path: test.info().outputPath(`join-password-${w}.png`), fullPage: true });
    await m.getByTestId("join-password-password").fill(first);
    await m.getByTestId("join-password-submit").click();
    await expect(m).toHaveURL(/\/($|\?|#)/);
    await expect(m.getByTestId("signed-out")).toHaveCount(0);
    await expect(m.getByTestId("join-page")).toHaveCount(0);
    expect(JSON.stringify(await m.evaluate(() => ({ ...localStorage, ...sessionStorage })))).not.toContain(first);

    // The member changes it from the Account menu.
    await m.getByTestId("tools-more").click();
    await m.getByTestId("more-change-password").click();
    await m.getByTestId("change-password-current").fill("not the password");
    await m.getByTestId("change-password-next").fill(second);
    await m.getByTestId("change-password-submit").click();
    await expect(m.getByTestId("change-password-error")).toHaveText("Your current password isn't right.");
    await m.getByTestId("change-password-current").fill(first);
    await m.getByTestId("change-password-next").fill(second);
    await m.getByTestId("change-password-submit").click();
    await expect(m.getByTestId("change-password-done")).toBeVisible();
    expect(await noOverflow(m)).toBe(0);

    // The owner makes a reset link on People; the member's row shows it once.
    await page.reload();
    const row = page.getByTestId("person-row").filter({ hasText: email });
    await row.getByTestId("person-reset").click();
    const reset = new URL(await row.getByTestId("person-reset-url").inputValue()).pathname;
    expect(reset).toMatch(/^\/reset\/[A-Za-z0-9_-]{16,128}$/);
    expect(await noOverflow(page)).toBe(0);
    // The link field spans the row (commander's check: it was ~170px and cut the link off).
    const field = (await row.getByTestId("person-reset-url").boundingBox())!, rowBox = (await row.boundingBox())!;
    expect(field.width).toBeGreaterThan(rowBox.width * 0.8);
    expect(field.height).toBeLessThan(60);
    await row.screenshot({ path: test.info().outputPath(`person-reset-${w}.png`) });
    await row.getByTestId("person-reset-done").click();
    await expect(row.getByTestId("person-reset-url")).toHaveCount(0);

    // The reset link: a new password, every sign-in ends, then the signed-out page's password sign-in.
    const r = await (await browser.newContext({ baseURL, viewport: size })).newPage();
    await r.goto(reset);
    await r.getByTestId("reset-password").fill(third);
    await tall(r, ["reset-password", "reset-submit"]);
    expect(await noOverflow(r)).toBe(0);
    await r.screenshot({ path: test.info().outputPath(`reset-${w}.png`), fullPage: true });
    await r.getByTestId("reset-submit").click();
    await expect(r.getByTestId("reset-done")).toBeVisible();
    await r.goto(reset);
    await expect(r.getByTestId("reset-unknown")).toBeVisible();
    await r.goto("/");
    await r.getByTestId("password-signin").locator("summary").click();
    await r.getByTestId("password-signin-email").fill(email);
    await r.getByTestId("password-signin-password").fill(second);
    await r.getByTestId("password-signin-submit").click();
    await expect(r.getByTestId("password-signin-error")).toHaveText("That email and password don't match.");
    await tall(r, ["password-signin-email", "password-signin-password", "password-signin-submit"]);
    expect(await noOverflow(r)).toBe(0);
    await r.screenshot({ path: test.info().outputPath(`password-signin-${w}.png`), fullPage: true });
    await r.getByTestId("password-signin-password").fill(third);
    await r.getByTestId("password-signin-submit").click();
    await expect(r.getByTestId("signed-out")).toHaveCount(0);
    await r.context().close();
    await ctx.close();
  });
}
