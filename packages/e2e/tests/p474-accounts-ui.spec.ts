import { expect, test } from "@playwright/test";
import { ownServer } from "./own-server";

// #474 on the provider card: the account list and its layout. The account routes (be-4's slice) are stubbed in the page, so this
// checks the web side alone, at 390 in English and at 1280 and 390 in 简体中文.
// #280: en at 1280 and the rename, add and sign-out flow are covered by unit tests in p474-provider-accounts.test.tsx
// (:28 list, :36 rename PATCH, :53 sign out, :63 add with label). [automapal-orcie-fe-4]
// Author: automapal-orcie-fe-3.
const srv = ownServer("qa-p474-ui");
const A = "a".repeat(32), B = "b".repeat(32);

test.describe.configure({ mode: "serial" });
let cookies: Awaited<ReturnType<typeof srv.owner>>["cookies"];
test.beforeAll(async () => { await srv.setup(); cookies = (await srv.owner()).cookies; });
test.afterAll(async () => { await srv.teardown(); });
for (const [loc, width] of [["en", 390], ["zh-CN", 1280], ["zh-CN", 390]] as const) {
  test(`accounts on the Claude card: list and layout (${loc}, ${width})`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.context().addCookies(cookies);
    const accounts = [
      { id: A, providerId: "claude", label: "Default", signedIn: true, kind: "oauth", addedAt: "2026-12-01T00:00:00Z" },
      { id: B, providerId: "claude", label: "Work", signedIn: true, kind: "oauth", addedAt: "2026-12-02T00:00:00Z" },
    ];
    await page.route("**/api/providers", async (r) => {
      if (r.request().method() !== "GET") return r.fallback();
      let res; let j;
      try { res = await r.fetch(); j = await res.json(); } catch { return; } // the page went away mid-request
      const list = (Array.isArray(j) ? j : j.providers).map((p: { id: string }) => (p.id === "claude" ? { ...p, signedIn: true, kind: "token" } : p));
      await r.fulfill({ response: res, json: Array.isArray(j) ? list : { ...j, providers: list } });
    });
    await page.route("**/api/providers/claude/accounts**", async (r) => {
      if (r.request().method() === "GET") return r.fulfill({ json: { accounts } });
      return r.fallback();
    });
    await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), loc);
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${srv.base()}/settings/providers`);
    const panel = page.getByTestId("provider-accounts-claude");
    await expect(panel).toBeVisible();
    await expect(panel.locator(`[data-testid^="account-claude-"]`)).toHaveCount(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await panel.screenshot({ path: test.info().outputPath(`list-${loc}-${width}.png`) });
  });
}
