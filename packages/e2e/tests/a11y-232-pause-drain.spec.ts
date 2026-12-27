import { expect, test, type Page } from "@playwright/test";
import { CSRF, signInAsOwner } from "./helpers";

// #232 PauseControls + DrainBanner a11y pass [automapal-orcie-frontend]. By hand with axe-core 4.11 (wcag2a/aa, wcag21a/aa,
// wcag22aa, best-practice) on the Pause banner and the Update now banner, en + zh-CN at 1280 and 390. Each action left focus on
// <body>: Pause all is replaced by the Paused tag, and Resume and Update now hide their banners. Now focus moves to Resume, back to
// Pause all (or the composer where the sidebar is hidden), and to the composer (the first sidebar page on a phone Home). The repo has no axe; set
// ORCIE_AXE_JS to an axe.min.js to rerun the scan here; without it the spec checks focus, layout and names only.

const LANGS = [["en", { resume: "Resume", skip: "Update now" }], ["zh-CN", { resume: "恢复", skip: "立即更新" }]] as const;
const SIZES = [[1280, 800], [390, 844]] as const;
const setLang = (page: Page, lang: string) => page.addInitScript((l) => { try { localStorage.setItem("orcie.locale", l); } catch { /* none */ } }, lang);
const focused = (page: Page) => page.evaluate(() => {
  const el = document.activeElement as HTMLElement | null;
  return el && el !== document.body ? (el.getAttribute("data-testid") ?? el.tagName.toLowerCase()) : "body";
});
const noSideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

async function axe(page: Page, include: string): Promise<string[]> {
  const path = process.env.ORCIE_AXE_JS;
  if (!path) return [];
  // The app's CSP allows same-origin scripts only, so axe is served from a stubbed same-origin path.
  await page.route("**/__axe232.js", (route) => route.fulfill({ path, contentType: "text/javascript" }));
  await page.addScriptTag({ url: "/__axe232.js" });
  return page.evaluate(async (sel) => {
    const w = window as unknown as { axe: { run: (ctx: unknown, opts: unknown) => Promise<{ violations: Array<{ id: string; nodes: unknown[] }> }> } };
    const r = await w.axe.run({ include: [sel] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((v) => `${v.id} (${v.nodes.length})`);
  }, include);
}

/** Says the optional drain route is served and answers GET /api/drain with one running turn; Update now clears it. */
async function mockDrain(page: Page) {
  let draining = true;
  await page.route("**/api/session", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const res = await route.fetch();
    const body = await res.json() as { features?: Record<string, unknown> };
    return route.fulfill({ response: res, json: { ...body, features: { ...(body.features ?? {}), drain: true } } });
  });
  await page.route("**/api/drain**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/drain/skip") { draining = false; return route.fulfill({ status: 202, json: { draining: false, running: [] } }); }
    return route.fulfill({ json: draining ? { draining: true, running: [{ agentId: "echo", name: "Echo" }] } : { draining: false, running: [] } });
  });
}

test.afterEach(async ({ page }) => {
  const s = await signInAsOwner(page.request);
  await page.request.post("/api/resume", { headers: { [CSRF]: s.csrfToken }, data: {} });
});

for (const [lang, words] of LANGS) {
  for (const [w, h] of SIZES) {
    const phone = w <= 640;
    test(`#232 Pause all and Resume keep focus on a control at ${w} (${lang})`, async ({ page }) => {
      await signInAsOwner(page.request);
      await page.setViewportSize({ width: w, height: h });
      await setLang(page, lang);
      // The sidebar (with Pause all) shows beside a chat on desktop, and alone on a phone's Home.
      await page.goto(phone ? "/" : "/c/dm-echo");
      await expect(page.locator("html")).toHaveAttribute("lang", lang);
      await page.getByTestId("pause-all").focus();
      await page.keyboard.press("Enter");
      await expect(page.getByTestId("paused-tag")).toBeVisible();
      // Desktop: the Resume banner sits above the chat. A phone's Home shows the sidebar alone (no banner, no composer, Home hidden), so the first page in the sidebar.
      await expect.poll(() => focused(page)).toBe(phone ? "gs-phone" : "resume-all");

      if (phone) await page.goto("/c/dm-echo");
      const resume = page.getByTestId("resume-all");
      await expect(resume).toHaveText(words.resume);
      await expect(resume).toHaveAccessibleDescription(/\S/);
      const box = await resume.boundingBox();
      expect(box!.height).toBeGreaterThanOrEqual(phone ? 44 : 32);
      expect(await noSideways(page)).toBe(true);
      expect(await axe(page, '[data-testid="pause-banner"]')).toEqual([]);
      await page.screenshot({ path: test.info().outputPath(`pause-banner-${lang}-${w}.png`) });

      await resume.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByTestId("pause-banner")).toHaveCount(0);
      // Back to Pause all where the sidebar shows; on a phone the chat hides it, so the composer.
      await expect.poll(() => focused(page)).toBe(phone ? "composer-input" : "pause-all");
    });

    test(`#232 Update now moves focus on when the banner goes at ${w} (${lang})`, async ({ page }) => {
      await signInAsOwner(page.request);
      await page.setViewportSize({ width: w, height: h });
      await setLang(page, lang);
      await mockDrain(page);
      // A phone's Home carries the banner in the sidebar; desktop and a phone chat carry it above the chat.
      const id = phone ? "drain-banner-phone" : "drain-banner";
      await page.goto(phone ? "/" : "/c/dm-echo");
      const skip = page.getByTestId(`${id}-skip`);
      await expect(skip).toHaveText(words.skip);
      await expect(skip).toHaveAccessibleDescription(/Echo/);
      expect((await skip.boundingBox())!.height).toBeGreaterThanOrEqual(phone ? 44 : 32);
      expect(await noSideways(page)).toBe(true);
      expect(await axe(page, `[data-testid="${id}"]`)).toEqual([]);
      await page.screenshot({ path: test.info().outputPath(`drain-banner-${lang}-${w}.png`) });
      await skip.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByTestId(id)).toHaveCount(0);
      await expect.poll(() => focused(page)).toBe(phone ? "gs-phone" : "composer-input");
    });
  }
}
