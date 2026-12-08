import { expect, test } from "@playwright/test";
import { ownServer } from "./own-server";
import { NAME_DOMAIN } from "@orcie/contract";

// C0 on the page (Settings → Automapal cloud): the owner, with two-step passed, connects this Orcie. The test login runs the
// cloud in process and approves at once, so everything after the button is the real client: the approve link (https only),
// then the page following along until it says Connected. D99: link first; the name field appears only once linked, and a
// first name is approved at once with no Google step.
const srv = ownServer("qa-cloud-ui");

test.describe("Settings: connect to the Automapal cloud", () => {
  test.describe.configure({ mode: "serial" });
  test.beforeAll(async () => { await srv.setup(); });
  test.afterAll(async () => { await srv.teardown(); });

  for (const [width, height] of [[1280, 800], [390, 844]] as const) {
    test(`connect from Settings (${width})`, async ({ page }) => {
      const { cookies } = await srv.owner();
      await page.context().addCookies(cookies);
      await page.setViewportSize({ width, height });
      await page.goto(`${srv.base()}/settings`);
      const section = page.getByTestId("cloud-section");
      await expect(section).toBeVisible();
      if (await page.getByTestId("cloud-connect").count()) {
        // D99: link first. The button signs in with Google; there is no name field until this Orcie is linked.
        await expect(page.getByTestId("cloud-connect")).toBeEnabled();
        await expect(page.getByTestId("cloud-connect")).toHaveText("Sign in with Google to link this Orcie");
        await expect(page.getByTestId("cloud-connect-name")).toHaveCount(0);
        await expect(page.getByTestId("cloud-name")).toHaveCount(0);
        // D97 (b): the connect step says the cloud could read or change public-address traffic.
        await expect(page.getByTestId("cloud-trust")).toHaveText("Your public address goes through the Automapal cloud, which could read or change this traffic. 127.0.0.1 does not.");
        await section.screenshot({ path: test.info().outputPath(`cloud-connect-step-${width}.png`) });
        await page.getByTestId("cloud-connect").click();
        const approve = page.getByTestId("cloud-approve");
        await expect(approve.or(page.getByTestId("cloud-connected"))).toBeVisible();
        if (await approve.count()) expect(await approve.getAttribute("href")).toMatch(/^https:\/\//);
        // D99: a link with no name; the test cloud approves it at once (the Google step is the cloud's, not this page's).
      }
      await expect(page.getByTestId("cloud-connected")).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId("cloud-connected")).toContainText("Connected");
      await expect(page.getByTestId("cloud-error")).toHaveCount(0);
      await expect(page.getByTestId("cloud-trust")).toHaveText("Your public address goes through the Automapal cloud, which could read or change this traffic. 127.0.0.1 does not.");
      await section.screenshot({ path: test.info().outputPath(`cloud-connected-${width}.png`) });
      // D99: once linked, the section names the Google account, masked, and goes on to the name. A first name is approved at once.
      await expect(page.getByTestId("cloud-name-pick").or(page.getByTestId("cloud-address-block"))).toBeVisible();
      if (await page.getByTestId("cloud-name-pick").count()) {
        // Claim name and Disconnect… don't touch (commander's 1280/390 on 6c0e9694 found a 0px gap).
        const claimBox = (await page.getByTestId("cloud-name-claim").boundingBox())!;
        const discBox = (await page.getByTestId("cloud-disconnect").boundingBox())!;
        expect(discBox.y - (claimBox.y + claimBox.height)).toBeGreaterThanOrEqual(8);
        await page.getByTestId("cloud-name").fill("QA-Cloud");
        await expect(page.getByTestId("cloud-name")).toHaveValue("qa-cloud");
        await expect(page.getByTestId("cloud-name-hint")).toContainText(`https://qa-cloud.${NAME_DOMAIN}`);
        await page.getByTestId("cloud-name-claim").click();
      }
      await expect(page.getByTestId("cloud-address-block")).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId("cloud-name-approve")).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: test.info().outputPath(`cloud-${width}.png`) });
    });
  }
  // Disconnect (after both connects): asks first with the 30-day words, then the section is back at Connect, and the in-process
  // cloud has the delete route, so it reads Disconnected (pending only when the cloud hasn't confirmed). Phone size.
  test("disconnect from Settings (390)", async ({ page }) => {
    const { cookies } = await srv.owner();
    await page.context().addCookies(cookies);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${srv.base()}/settings`);
    await expect(page.getByTestId("cloud-connected")).toBeVisible({ timeout: 15_000 });
    const open = page.getByTestId("cloud-disconnect");
    expect((await open.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await open.click();
    await expect(page.getByTestId("cloud-disconnect-confirm")).toContainText("The name stays reserved for you for 30 days.");
    await page.screenshot({ path: test.info().outputPath("cloud-disconnect-390.png") });
    await page.getByTestId("cloud-disconnect-yes").click();
    await expect(page.getByTestId("cloud-disconnected").or(page.getByTestId("cloud-disconnect-pending"))).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("cloud-connected")).toHaveCount(0);
    await expect(page.getByTestId("cloud-connect")).toBeVisible();
    await expect(page.getByTestId("cloud-error")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
});
