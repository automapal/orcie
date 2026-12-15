import { expect, test, type Page } from "@playwright/test";
import { ownServer, totp } from "./own-server";

// D115 on the page, real routes, a server of its own (a co-owner changes what room turns read, so not on the shared one):
// the first owner makes a co-owner link on People; someone joins with an email and password, is held until they set up an
// authenticator, then gets the owner's app with the first-owner-only parts of Settings left out; the first owner sees them
// tagged Co-owner, clears their authenticator and makes them a member. At 1280 and 390.
const noOverflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

for (const w of [1280, 390]) {
  const srv = ownServer(`qa-d115-coowner-${w}`);
  test.describe(`co-owner at ${w}`, () => {
    test.beforeAll(async () => { await srv.setup(); });
    test.afterAll(async () => { await srv.teardown(); });

    test(`invite, enrol, limits, reset and demote at ${w}`, async ({ page, browser }) => {
      const size = { width: w, height: w === 390 ? 844 : 800 };
      const { cookies } = await srv.owner();
      await page.context().addCookies(cookies);
      await page.setViewportSize(size);
      await page.goto(`${srv.base()}/people`);
      const links = page.getByTestId("invite-links");
      await links.getByTestId("link-new").click();
      await links.getByTestId("link-several").click();
      await links.getByTestId("access-role-owner").click();
      await expect(links.getByTestId("link-single")).toBeChecked();
      await expect(links.getByTestId("access-owner-note")).toBeVisible();
      await expect(links.getByTestId("access-room")).toHaveCount(0);
      expect(await noOverflow(page)).toBe(0);
      await links.screenshot({ path: test.info().outputPath(`coowner-link-form-${w}.png`) });
      await links.getByTestId("link-create").click();
      const path = new URL(await links.getByTestId("link-url").inputValue()).pathname;
      await links.getByTestId("link-done").click();
      await expect(links.getByTestId("link-row").first()).toContainText("co-owner");

      // They join with a password and must set up an authenticator before anything else.
      const email = `co${w}@example.test`;
      const ctx = await browser.newContext({ viewport: size });
      const co = await ctx.newPage();
      await co.goto(`${srv.base()}${path}`);
      await co.getByTestId("join-password-email").fill(email);
      await co.getByTestId("join-password-password").fill("co-owner long password");
      await co.getByTestId("join-password-submit").click();
      await co.getByTestId("twofa-start").click();
      await co.locator("details.secret summary").click();
      const secret = ((await co.getByTestId("twofa-secret").textContent()) ?? "").replace(/\s/g, "");
      await co.getByTestId("twofa-code").fill(totp(secret, Date.now()));
      await co.getByTestId("twofa-confirm").click();
      await expect(co.getByTestId("recovery-codes")).toBeVisible();
      await co.getByTestId("recovery-saved").check();
      await co.getByTestId("twofa-done").click();
      await expect(co.getByTestId("conversation-list")).toBeVisible();

      // A co-owner's Settings has every owner setting (the owner's decision) except the first owner's own Google sign-in.
      // D122: each Settings section has its own address.
      await co.goto(`${srv.base()}/settings/account`);
      await expect(co.getByTestId("open-passwords")).toHaveCount(1); // D122: Passwords is in the sidebar (hidden behind Settings on a phone)
      await expect(co.getByTestId("settings-section-account")).toBeVisible();
      await expect(co.getByTestId("google-link")).toHaveCount(0);
      await co.goto(`${srv.base()}/settings/connections`);
      await expect(co.getByTestId("cloud-section")).toBeVisible();
      await co.goto(`${srv.base()}/settings/safety`);
      await expect(co.getByTestId("safety-relaxed")).toBeEnabled();
      await expect(co.getByTestId("host-agents-switch")).toBeEnabled(); // D114: any owner (a4a1c94b)
      expect(await noOverflow(co)).toBe(0);
      await co.screenshot({ path: test.info().outputPath(`coowner-settings-${w}.png`), fullPage: true });
      // ...and their People page offers no co-owner links and no controls over the first owner.
      await co.goto(`${srv.base()}/people`);
      await co.getByTestId("invite-links").getByTestId("link-new").click();
      await expect(co.getByTestId("access-role-owner")).toHaveCount(0);
      await expect(co.getByTestId("person-demote")).toHaveCount(0);

      // The first owner sees them as Co-owner, clears their authenticator (their sign-in ends), then makes them a member.
      await page.reload();
      const row = page.getByTestId("person-row").filter({ hasText: email });
      await expect(row.getByTestId("person-owner-tag")).toHaveText("Co-owner");
      expect(await noOverflow(page)).toBe(0);
      await row.screenshot({ path: test.info().outputPath(`coowner-row-${w}.png`) });
      await row.getByTestId("person-2fa-reset").click();
      await row.getByTestId("person-2fa-reset-confirm").click();
      await co.reload();
      await expect(co.getByTestId("signed-out")).toBeVisible();
      await row.getByTestId("person-demote").click();
      await expect(page.getByTestId("edit-access-demote-note")).toBeVisible();
      await page.getByTestId("edit-access-save").click();
      await expect(row.getByTestId("person-owner-tag")).toHaveCount(0);
      await ctx.close();
    });
  });
}
