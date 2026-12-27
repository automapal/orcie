import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { ownServer } from "./own-server";

// [automapal-orcie-fe-3] Lead #318: a11y pass on the sign-in page, two-factor setup and Get started, in en and zh-CN at 390 and 1280.
// Each Copy button is described by its command and a copy is said in a status line, focus stays on the button (Escape too);
// a wrong two-factor code marks the field invalid with the error as its description and focus back in it; the next Get started
// step is aria-current="step". Set ORCIE_AXE_JS to an axe.min.js to scan; without it the spec checks focus, names and layout.
const LANGS = [["en", "Copied: orcie signin"], ["zh-CN", "已复制：orcie signin"]] as const;
const SIZES = [[390, 844], [1280, 800]] as const;
const setLang = (page: Page, l: string) => page.addInitScript((x) => { try { localStorage.setItem("orcie.locale", x); } catch { /* none */ } }, l);
const noSideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

async function axe(page: Page, include: string): Promise<string[]> {
  const path = process.env.ORCIE_AXE_JS;
  if (!path || !existsSync(path)) return [];
  // The app's CSP allows same-origin scripts only, so axe is served from a stubbed same-origin path.
  await page.route("**/__axefe3s.js", (route) => route.fulfill({ path, contentType: "text/javascript" }));
  if (!(await page.evaluate(() => "axe" in window))) await page.addScriptTag({ url: "/__axefe3s.js" });
  return page.evaluate(async (sel) => {
    const w = window as unknown as { axe: { run: (ctx: unknown, opts: unknown) => Promise<{ violations: Array<{ id: string; nodes: Array<{ target: string[] }> }> }> } };
    const r = await w.axe.run({ include: [sel] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  }, include);
}

const srv = ownServer("fe3-signin-a11y");
test.describe("signin pages a11y (lead #318)", () => {
  test.describe.configure({ mode: "serial", timeout: 90_000 });
  test.beforeAll(async () => { await srv.setup(); });
  test.afterAll(async () => { await srv.teardown(); });

  for (const [lang, copiedStatus] of LANGS) for (const [w, h] of SIZES) {
    test(`sign-in page ${lang} ${w}: Copy described by its command, copy announced, focus kept, axe clean`, async ({ page }) => {
      await setLang(page, lang);
      await page.setViewportSize({ width: w, height: h });
      await page.goto(`${srv.base()}/`);
      await expect(page.locator("html")).toHaveAttribute("lang", lang);
      const btn = page.getByTestId("signin-copy");
      await expect(btn).toHaveAccessibleDescription("orcie signin");
      await expect(page.getByTestId("signin-copy-folder")).toHaveAccessibleDescription(/orcie signin/);
      const status = page.getByTestId("signin-copy-status");
      await expect(status).toHaveAttribute("role", "status");
      await expect(status).toHaveText("");
      await btn.focus();
      await page.keyboard.press("Enter");
      await expect(status).toHaveText(copiedStatus);
      await expect(btn).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(btn).toBeFocused();
      expect(await noSideways(page)).toBe(0);
      expect(await axe(page, "main")).toEqual([]);
    });
  }

  for (const [lang] of LANGS) for (const [w, h] of SIZES) {
    test(`two-factor setup ${lang} ${w}: a wrong code marks the field, the error describes it, focus back in it`, async ({ page }) => {
      // The test login, not srv.owner(): that one turns two-factor on, and setup is then gone. These runs never finish setup.
      const token = readFileSync(path.join(srv.dataDir(), "service-token"), "utf8").trim();
      expect((await page.context().request.post(`${srv.base()}/api/test/login`, { data: { as: "owner" }, headers: { authorization: `Bearer ${token}` } })).status()).toBe(200);
      await setLang(page, lang);
      await page.setViewportSize({ width: w, height: h });
      await page.goto(`${srv.base()}/settings/two-factor`);
      await expect(page.getByTestId("twofa-title")).toBeFocused();
      const start = page.getByTestId("twofa-start");
      await start.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByTestId("twofa-scan-lead")).toBeFocused();
      const code = page.getByTestId("twofa-code");
      await expect(code).not.toHaveAttribute("aria-invalid", "true");
      await code.fill("000000");
      await page.getByTestId("twofa-confirm").focus();
      await page.keyboard.press("Enter");
      const err = page.getByTestId("twofa-error");
      await expect(err).toBeVisible();
      await expect(err).not.toHaveText("");
      await expect(code).toBeFocused();
      await expect(code).toHaveAttribute("aria-invalid", "true");
      await expect(code).toHaveAccessibleDescription((await err.textContent()) ?? "x");
      await page.keyboard.press("Escape");
      await expect(code).toBeFocused();
      expect(await noSideways(page)).toBe(0);
      expect(await axe(page, '[data-testid="twofa-enroll"]')).toEqual([]);
    });
  }

  for (const [lang] of LANGS) test(`Get started ${lang} 1280: the next step is the current one, axe clean`, async ({ page }) => {
    await page.context().addCookies((await srv.owner()).cookies);
    await setLang(page, lang);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${srv.base()}/`);
    await expect(page.getByTestId("gs-step").first()).toBeVisible();
    const current = page.locator('[data-testid="gs-step"][aria-current="step"]');
    await expect(current).toHaveCount(1);
    await expect(current).toHaveClass(/\bnext\b/);
    expect(await axe(page, '[data-testid="get-started"]')).toEqual([]);
  });
});
