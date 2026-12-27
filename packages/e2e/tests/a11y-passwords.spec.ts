import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page, type Route } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

// [automapal-orcie-frontend] Passwords by keyboard at 1280 and 390, in English and 简体中文: axe-clean (when ORCIE_AXE names an
// axe.min.js), Try again after a failed load puts focus on Add, the search's result count is in an always-present status, the
// delete step is described by its question and focus lands on Add after it, and nothing scrolls sideways. A server of its own:
// vault writes need an owner who passed 2FA (D56). The first list read is made to fail.
test.use({ bypassCSP: true, reducedMotion: "reduce" });
const srv = ownServer("fe-a11y-passwords");
const uniq = () => Math.random().toString(36).slice(2, 7);
const AXE = process.env.ORCIE_AXE && existsSync(process.env.ORCIE_AXE) ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
async function axeClean(page: Page, label: string) {
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  // Read until it holds: one axe run raced the list's re-render under release load [automapal-orcie-be-3].
  await expect(async () => {
  const v = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (d: Document, o: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
    const r = await w.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  });
  expect(v, label).toEqual([]);
  }).toPass({ timeout: 15_000 });
}
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const description = (page: Page, testId: string) => page.getByTestId(testId).evaluate((el) => (el.getAttribute("aria-describedby") ?? "")
  .split(/\s+/).filter(Boolean).map((id) => document.getElementById(id)?.textContent ?? `#${id} missing`).join(" "));

test.describe("Passwords a11y", () => {
  test.describe.configure({ mode: "serial" });
  test.beforeAll(async () => { await srv.setup(); });
  test.afterAll(async () => { await srv.teardown(); });

  for (const [w, h] of [[1280, 800], [390, 844]] as const) for (const zh of [false, true]) {
    test(`retry, search and delete by keyboard at ${w}${zh ? " in 简体中文" : ""}`, async ({ page }) => {
      const { request, csrf, cookies } = await srv.owner();
      const service = `pw${uniq()}`;
      const made = await request.post("/api/vault", { data: { service, account: "me@example.com", secret: "a11yCanary9x", url: "https://login.example/signin" }, headers: { [CSRF]: csrf } });
      expect(made.ok(), await made.text()).toBe(true);
      await page.context().addCookies(cookies);
      await page.setViewportSize({ width: w, height: h });
      if (zh) await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
      let failed = false;
      await page.route(/\/api\/vault(\?|$)/, (r: Route) => {
        if (!failed && r.request().method() === "GET") { failed = true; return r.fulfill({ status: 503, json: { error: { code: "vault_unavailable", message: "down" } } }); }
        return r.fallback();
      });
      await page.goto(`${srv.base()}/settings/passwords`);
      await expect(page.locator("html")).toHaveAttribute("lang", zh ? "zh-CN" : "en");

      // A failed load: Try again by keyboard, and focus goes to Add once the list is in.
      const retry = page.getByTestId("vault-load-retry");
      await expect(retry).toBeVisible();
      await expect.poll(() => overflow(page)).toBe(0);
      await axeClean(page, "load failed");
      await retry.focus();
      await page.keyboard.press("Enter");
      await expect(page.getByTestId("vault-load-error")).toHaveCount(0);
      await expect(page.getByTestId("vault-add")).toBeFocused();
      await expect(page.getByTestId(`vault-open-${service}`)).toBeVisible();
      await expect.poll(() => overflow(page)).toBe(0);
      await axeClean(page, "list");

      // The search: the status is there before typing, empty, and says what is left.
      const status = page.getByTestId("vault-search-status");
      await expect(status).toHaveAttribute("role", "status");
      await expect(status).toHaveText("");
      await page.getByTestId("vault-search").fill(service);
      await expect(status).toHaveText(zh ? "显示 1 个密码。" : "1 password shown.");
      await page.getByTestId("vault-search").fill("zzzq");
      await expect(status).toHaveText(zh ? "没有与“zzzq”匹配的密码。" : "No password matches “zzzq”.");
      await expect(page.getByTestId("vault-no-match")).toBeVisible();
      await expect.poll(() => overflow(page)).toBe(0);
      await axeClean(page, "no match");
      await page.getByTestId("vault-search").fill("");
      await expect(status).toHaveText("");

      // Delete asks first: the step is described by its question, Delete has focus, and after it focus is on Add.
      await page.getByTestId(`vault-open-${service}`).focus();
      await page.keyboard.press("Enter");
      await page.getByTestId(`vault-remove-${service}`).focus();
      await page.keyboard.press("Enter");
      const ask = page.getByTestId(`vault-remove-ask-${service}`);
      await expect(ask).toHaveAttribute("role", "alertdialog");
      await expect.poll(() => description(page, `vault-remove-ask-${service}`)).toContain(service);
      await expect(page.getByTestId(`vault-remove-confirm-${service}`)).toBeFocused();
      await expect.poll(() => overflow(page)).toBe(0);
      await axeClean(page, "delete step");
      await page.keyboard.press("Enter");
      await expect(page.getByTestId(`vault-entry-${service}`)).toHaveCount(0);
      await expect(page.getByTestId("vault-add")).toBeFocused();
      await expect.poll(() => overflow(page)).toBe(0);
      await axeClean(page, "deleted");
    });
  }
});
