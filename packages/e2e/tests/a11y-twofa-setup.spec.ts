import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { ownServer, totp } from "./own-server";

// Two-factor setup a11y by keyboard, at 1280 and 390 in en and zh-CN [automapal-orcie-frontend]. Before the fix, pressing Turn on
// with a wrong code left focus on <body> (the button turns disabled while busy and stays disabled once the code is cleared), Copy
// only changed its own text (nothing was announced), and the disabled Continue on the codes step wasn't tied to the hint that says
// why. If ORCIE_AXE names an axe.min.js file, each step is also checked with axe (WCAG 2.2 AA plus best practice).
test.use({ bypassCSP: true });
const AXE = process.env.ORCIE_AXE && existsSync(process.env.ORCIE_AXE) ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
async function axeClean(page: Page, label: string) {
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
    const r = await w.axe.run({ exclude: [['[data-testid="open-needs"]']] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  });
  expect(v, label).toEqual([]);
}
const SIZES = { desktop: { width: 1280, height: 800 }, phone: { width: 390, height: 844 } } as const;
const LANGS = ["en", "zh-CN"] as const;
const press = async (page: Page, testid: string, key = "Enter") => { await page.getByTestId(testid).first().focus(); await page.keyboard.press(key); };
const noOverflow = async (page: Page, label: string) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), label).toBe(0);

// One server per size: setup turns two-factor on, so each run needs an owner who hasn't set it up yet.
for (const lang of LANGS) for (const [size, viewport] of Object.entries(SIZES)) {
  test.describe(`Two-factor setup a11y (${lang} ${size})`, () => {
    test.describe.configure({ mode: "serial", timeout: 120_000 });
    const srv = ownServer(`a11y-twofa-setup-${lang}-${size}`);
    const token = () => readFileSync(path.join(srv.dataDir(), "service-token"), "utf8").trim();
    test.beforeAll(async () => { await srv.setup(); });
    test.afterAll(async () => { await srv.teardown(); });

    async function ownerPage(browser: Browser, viewport: { width: number; height: number }): Promise<Page> {
      const ctx = await browser.newContext({ viewport });
      await ctx.grantPermissions(["clipboard-read", "clipboard-write"], { origin: srv.base() });
      await ctx.addInitScript((l) => { try { localStorage.setItem("orcie.locale", l); } catch { /* none */ } }, lang);
      expect((await ctx.request.post(`${srv.base()}/api/test/login`, { data: { as: "owner" }, headers: { authorization: `Bearer ${token()}` } })).status()).toBe(200);
      const page = await ctx.newPage();
      await page.goto(`${srv.base()}/settings/two-factor`);
      await expect(page.locator("html")).toHaveAttribute("lang", lang);
      return page;
    }

    {
      test(`${size}: focus after a wrong code, Copy announced, Continue described (${lang})`, async ({ browser }) => {
        const page = await ownerPage(browser, viewport);
        await expect(page.getByTestId("twofa-title")).toBeFocused();
        await axeClean(page, "start");
        await noOverflow(page, "start");
        await press(page, "twofa-start");
        await expect(page.getByTestId("twofa-scan-lead")).toBeFocused();
        await axeClean(page, "scan");
        await noOverflow(page, "scan");
        await page.getByTestId("twofa-code").fill("000000");
        await press(page, "twofa-confirm"); // the button, not Enter in the field: the button turns disabled
        await expect(page.getByTestId("twofa-error")).toBeVisible();
        await expect(page.getByTestId("twofa-code")).toBeFocused();
        await expect(page.getByTestId("twofa-code")).toHaveValue("");
        await axeClean(page, "wrong code");
        await page.locator("details.secret summary").focus();
        await page.keyboard.press("Enter");
        await noOverflow(page, "secret open");
        await axeClean(page, "secret open");
        const secret = ((await page.getByTestId("twofa-secret").textContent()) ?? "").replace(/\s/g, "");
        await page.getByTestId("twofa-code").fill(totp(secret, Date.now()));
        await press(page, "twofa-confirm");
        await expect(page.getByTestId("twofa-codes-lead")).toBeFocused();
        const done = page.getByTestId("twofa-done");
        await expect(done).toBeDisabled();
        await expect(done).toHaveAccessibleDescription((await page.getByTestId("twofa-done-why").textContent()) ?? "x");
        await expect(page.getByTestId("recovery-copy-status")).toHaveAttribute("role", "status");
        await press(page, "recovery-copy");
        await expect(page.getByTestId("recovery-copy-status")).not.toBeEmpty();
        await expect(page.getByTestId("recovery-copy")).toBeFocused();
        await axeClean(page, "codes copied");
        await noOverflow(page, "codes");
        await press(page, "recovery-saved", "Space");
        await expect(done).toBeEnabled();
        await expect(done).not.toHaveAttribute("aria-describedby");
        await press(page, "twofa-done");
        await expect(page.getByTestId("twofa-enroll")).toHaveCount(0);
        await expect.poll(() => page.evaluate(() => document.activeElement !== document.body)).toBe(true);
        await page.context().close();
      });
    }
  });
}
