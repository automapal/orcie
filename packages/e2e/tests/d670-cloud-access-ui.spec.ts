import { expect, test } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

// #670 on a real server with the in-process cloud: once linked and named, Settings > Cloud has one Expose/Hide button for the
// server's own switch (PUT /api/cloud/access, #388/#790). The switch starts off, so the page says Hidden and never "Reachable",
// even with the tunnel up; Expose turns the server's switch on (GET /api/cloud says so), Hide turns it off again.
const srv = ownServer("qa-cloud-access");

const L = {
  en: {
    expose: "Expose it to the cloud", hide: "Hide it from the cloud",
    hidden: "Hidden: the address shows one plain page and nothing else. Nobody can sign in through it.",
    exposed: /^Exposed: /,
    // What "Exposed" claims; a hidden Orcie must never say it ("Not reachable yet." is fine).
    reachable: /from anywhere/i,
  },
  "zh-CN": {
    expose: "向云端公开", hide: "对云端隐藏",
    hidden: "已隐藏：云地址只显示一个简单页面，无法通过它登录。",
    exposed: /^已公开：/, reachable: /可以从任何地方/,
  },
} as const;

test.describe("Settings: the cloud address Expose/Hide button (#670)", () => {
  test.describe.configure({ mode: "serial" });
  test.beforeAll(async () => { await srv.setup(); });
  test.afterAll(async () => { await srv.teardown(); });

  for (const [locale, width, height] of [["en", 1280, 800], ["zh-CN", 390, 844], ["en", 390, 844], ["zh-CN", 1280, 800]] as const) {
    test(`hidden by default, Expose then Hide through the server's switch, ${locale} at ${width}`, async ({ page }) => {
      const T = L[locale];
      const { request, csrf, cookies } = await srv.owner();
      const access = async () => ((await (await request.get("/api/cloud")).json()) as { cloudAccess?: boolean }).cloudAccess;
      // Each case starts hidden, whatever the case before it left.
      expect((await request.put("/api/cloud/access", { headers: { [CSRF]: csrf }, data: { on: false } })).status()).toBe(200);
      await page.context().addCookies(cookies);
      await page.addInitScript((l) => { try { localStorage.setItem("orcie.locale", l); } catch { /* none */ } }, locale);
      await page.setViewportSize({ width, height });
      await page.goto(`${srv.base()}/settings/connections`);
      await expect(page.getByTestId("cloud-connect").or(page.getByTestId("cloud-connected"))).toBeVisible({ timeout: 15_000 });
      if (await page.getByTestId("cloud-connect").count()) await page.getByTestId("cloud-connect").click();
      await expect(page.getByTestId("cloud-name-pick").or(page.getByTestId("cloud-address-block"))).toBeVisible({ timeout: 15_000 });
      if (await page.getByTestId("cloud-name-pick").count()) {
        await page.getByTestId("cloud-name").fill("qa-cloud-access");
        await page.getByTestId("cloud-name-claim").click();
      }
      await expect(page.getByTestId("cloud-address-block")).toBeVisible({ timeout: 15_000 });

      const row = page.getByTestId("cloud-access-row");
      const btn = page.getByTestId("cloud-access");
      const hint = page.getByTestId("cloud-access-hint");
      await expect(row).toHaveAttribute("data-state", "hidden");
      await expect(btn).toHaveText(T.expose);
      await expect(hint).toHaveText(T.hidden);
      // Hidden must never read as reachable, from the tunnel line or the access line.
      await expect(page.getByTestId("cloud-tunnel")).not.toHaveText(T.reachable);
      await expect(hint).not.toHaveText(T.reachable);
      expect(await access()).toBe(false);
      expect((await btn.boundingBox())!.height).toBeGreaterThanOrEqual(width < 600 ? 44 : 32);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.getByTestId("cloud-section").screenshot({ path: test.info().outputPath(`cloud-access-hidden-${locale}-${width}.png`) });

      await btn.click();
      await expect(row).toHaveAttribute("data-state", "exposed");
      await expect(btn).toHaveText(T.hide);
      await expect(hint).toHaveText(T.exposed);
      await expect(page.getByTestId("cloud-error")).toHaveCount(0);
      expect(await access()).toBe(true);
      await page.getByTestId("cloud-section").screenshot({ path: test.info().outputPath(`cloud-access-exposed-${locale}-${width}.png`) });

      await btn.click();
      await expect(row).toHaveAttribute("data-state", "hidden");
      await expect(btn).toHaveText(T.expose);
      await expect(hint).toHaveText(T.hidden);
      expect(await access()).toBe(false);
      await request.dispose();
    });
  }
});
