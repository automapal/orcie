import { expect, test, type Page } from "@playwright/test";
import { ownServer } from "./own-server";

// #633 part 1 on the page (Author: automapal-orcie-fe-2): Settings > Browser sets the per-file download cap for every agent
// against the real server (GET/PUT /api/browser/download-cap). At 1280 and 390, in English and 简体中文: the cap loads,
// a value out of 1..10240 is refused on the page, a good one is saved and still there after a reload, and nothing overflows.
const srv = ownServer("fe-p633-browser-settings");
test.beforeAll(async () => { await srv.setup(); });
test.afterAll(async () => { await srv.teardown(); });
const noOverflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  test(`Settings > Browser download cap at ${w}`, async ({ page }) => {
    const { cookies } = await srv.owner();
    await page.context().addCookies(cookies);
    await page.setViewportSize({ width: w, height: h });
    await page.goto(`${srv.base()}/settings/browser`);
    const input = page.getByTestId("browser-cap");
    await expect(input).toBeVisible();
    await expect(page.getByTestId("browser-cap-hint")).toContainText("10240 MB");
    await input.fill("20000");
    await page.getByTestId("browser-cap-save").click();
    await expect(page.getByTestId("browser-cap-note")).toHaveText("Enter a whole number of MB from 1 to 10240.");
    const mb = w === 1280 ? "2048" : "512";
    await input.fill(mb);
    await page.getByTestId("browser-cap-save").click();
    await expect(page.getByTestId("browser-cap-note")).toHaveText(`Saved: files up to ${mb} MB can be downloaded.`);
    expect(await noOverflow(page)).toBe(0);
    const save = (await page.getByTestId("browser-cap-save").boundingBox())!;
    expect(save.x + save.width).toBeLessThanOrEqual(w);
    await page.screenshot({ path: test.info().outputPath(`p633-browser-${w}.png`), fullPage: true });
    await page.reload();
    await expect(page.getByTestId("browser-cap")).toHaveValue(mb);
    // 简体中文
    await page.evaluate(() => localStorage.setItem("orcie.locale", "zh-CN"));
    await page.reload();
    await expect(page.getByTestId("browser-settings")).toContainText("浏览器下载");
    await expect(page.getByTestId("browser-cap-hint")).toContainText("1 到 10240 MB");
    expect(await noOverflow(page)).toBe(0);
    await page.screenshot({ path: test.info().outputPath(`p633-browser-${w}-zh.png`), fullPage: true });
  });
}
