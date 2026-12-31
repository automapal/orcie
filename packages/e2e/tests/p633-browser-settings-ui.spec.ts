import { expect, test, type Page } from "@playwright/test";
import { ownServer } from "./own-server";

// #633 part 1 on the page (Author: automapal-orcie-fe-2): Settings > Browser sets the per-file download cap for every agent
// against the real server (GET/PUT /api/browser/download-cap). At 1280 and 390, in English and 简体中文: the cap loads,
// a value over the server's limitMb (the browser disk, else the free space) is refused on the page, a good one is saved and still there after a reload, and nothing overflows.
const srv = ownServer("fe-p633-browser-settings");
test.beforeAll(async () => { await srv.setup(); });
test.afterAll(async () => { await srv.teardown(); });
// Free-space drift allowed between two reads, in MB (release e2e saw 1022 MB beside agent image pulls).
const DRIFT = 4096;
const noOverflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  test(`Settings > Browser download cap at ${w}`, async ({ page }) => {
    const { cookies } = await srv.owner();
    await page.context().addCookies(cookies);
    await page.setViewportSize({ width: w, height: h });
    const cap = await (await page.request.get(`${srv.base()}/api/browser/download-cap`)).json() as { maxMb: number; limitMb: number };
    expect(Number.isSafeInteger(cap.limitMb) && cap.limitMb >= 1).toBe(true);
    await page.goto(`${srv.base()}/settings/browser`);
    const input = page.getByTestId("browser-cap");
    await expect(input).toBeVisible();
    // With no browser disk the bound is the free space, which moves between reads (by GBs while other containers pull images on
    // the same disk): the page's own bound must be near the server's (DRIFT), and the rest of the test uses the page's.
    const lim = Number(await input.getAttribute("max"));
    expect(Math.abs(lim - cap.limitMb), "max near the server's limitMb").toBeLessThanOrEqual(DRIFT);
    await expect(page.getByTestId("browser-cap-hint")).toContainText(`${lim} MB`);
    // #94: refuse, save and reload run once, at 1280; 390 checks text and layout only. [automapal-orcie-frontend]
    if (w === 1280) {
      await input.fill(String(lim + 1));
      await page.getByTestId("browser-cap-save").click();
      await expect(page.getByTestId("browser-cap-note")).toHaveText(`Enter a whole number of MB from 1 to ${lim}.`);
      // A small disk can make the run save the whole limit; pick a value that differs from the saved one (or Save stays off).
      const want = Math.min(lim, 2048);
      const mb = String(want !== cap.maxMb ? want : want > 1 ? want - 1 : 2);
      await input.fill(mb);
      await page.getByTestId("browser-cap-save").click();
      await expect(page.getByTestId("browser-cap-note")).toHaveText(`Saved: files up to ${mb} MB can be downloaded.`);
    }
    expect(await noOverflow(page)).toBe(0);
    const save = (await page.getByTestId("browser-cap-save").boundingBox())!;
    expect(save.x + save.width).toBeLessThanOrEqual(w);
    await page.screenshot({ path: test.info().outputPath(`p633-browser-${w}.png`), fullPage: true });
    if (w === 1280) {
      const saved = await page.getByTestId("browser-cap").inputValue();
      await page.reload();
      await expect(page.getByTestId("browser-cap")).toHaveValue(saved);
    }
    // 简体中文
    await page.evaluate(() => localStorage.setItem("orcie.locale", "zh-CN"));
    await page.reload();
    await expect(page.getByTestId("browser-settings")).toContainText("浏览器下载");
    const zh = (await page.getByTestId("browser-cap-hint").textContent()) ?? "";
    const n = Number(/1 到 (\d+) MB/.exec(zh)?.[1]);
    // Read the limit again: the zh check runs after a save and two reloads. [automapal-commander]
    const now = await (await page.request.get(`${srv.base()}/api/browser/download-cap`)).json() as { limitMb: number };
    expect(Math.abs(n - now.limitMb), zh).toBeLessThanOrEqual(DRIFT);
    expect(await noOverflow(page)).toBe(0);
    await page.screenshot({ path: test.info().outputPath(`p633-browser-${w}-zh.png`), fullPage: true });
  });
}

// The refusal the owner sees in Audit names where to raise the cap. The real server can't be made to download an over-cap
// file here, so the audit page is fed the server's exact refusal entry; everything else is the real app.
const REFUSED = "\"big.iso\" (file name chosen by the web page): over the 100 MB per-file cap; ask the owner to raise it in Settings > Browser (up to 10240 MB)";
for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  test(`Audit over-the-cap refusal says where to raise it at ${w}`, async ({ page }) => {
    const { cookies } = await srv.owner();
    await page.context().addCookies(cookies);
    await page.setViewportSize({ width: w, height: h });
    await page.route(/\/api\/audit(\?|$)/, (r) => r.fulfill({ json: { entries: [{ id: 1, at: new Date().toISOString(), kind: "browser.download_refused", detail: REFUSED }] } }));
    await page.goto(`${srv.base()}/audit`);
    const row = page.locator('[data-testid="audit-row"][data-kind="browser.download_refused"]');
    await expect(row).toContainText("Browser download refused");
    await expect(row.getByTestId("audit-cap-hint")).toHaveText("To allow bigger files, raise the per-file cap in Settings → Browser.");
    expect(await noOverflow(page)).toBe(0);
    await page.screenshot({ path: test.info().outputPath(`p633-audit-${w}.png`), fullPage: true });
    await page.evaluate(() => localStorage.setItem("orcie.locale", "zh-CN"));
    await page.reload();
    await expect(row).toContainText("浏览器下载被拒绝");
    await expect(row.getByTestId("audit-cap-hint")).toContainText("“设置 → 浏览器”");
    expect(await noOverflow(page)).toBe(0);
    await page.screenshot({ path: test.info().outputPath(`p633-audit-${w}-zh.png`), fullPage: true });
  });
}
