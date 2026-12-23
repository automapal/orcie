import { expect, test } from "@playwright/test";
import { ownServer } from "./own-server";

// #474 on the provider card: list, add with a name, rename, sign one account out. The account routes (be-4's slice) are stubbed
// in the page, so this checks the web side alone: what is sent and what is shown, at 1280 and 390, in English and 简体中文.
// Author: automapal-orcie-fe-3.
const srv = ownServer("qa-p474-ui");
const A = "a".repeat(32), B = "b".repeat(32);
const TOKEN = `sk-ant-oat01-${"Q".repeat(30)}`;

test.describe.configure({ mode: "serial" });
let cookies: Awaited<ReturnType<typeof srv.owner>>["cookies"];
test.beforeAll(async () => { await srv.setup(); cookies = (await srv.owner()).cookies; });
test.afterAll(async () => { await srv.teardown(); });
for (const [loc, width] of [["en", 1280], ["en", 390], ["zh-CN", 1280], ["zh-CN", 390]] as const) {
  test(`accounts on the Claude card: rename, add, sign out (${loc}, ${width})`, async ({ page }) => {
    test.setTimeout(90_000);
    {
      await page.context().addCookies(cookies);
      let accounts = [
        { id: A, providerId: "claude", label: "Default", signedIn: true, kind: "oauth", addedAt: "2026-12-01T00:00:00Z" },
        { id: B, providerId: "claude", label: "Work", signedIn: true, kind: "oauth", addedAt: "2026-12-02T00:00:00Z" },
      ];
      const sent: string[] = [];
      await page.route("**/api/providers", async (r) => {
        if (r.request().method() !== "GET") return r.fallback();
        let res; let j;
        try { res = await r.fetch(); j = await res.json(); } catch { return; } // the page went away mid-request
        const list = (Array.isArray(j) ? j : j.providers).map((p: { id: string }) => (p.id === "claude" ? { ...p, signedIn: true, kind: "token" } : p));
        await r.fulfill({ response: res, json: Array.isArray(j) ? list : { ...j, providers: list } });
      });
      await page.route("**/api/providers/claude/accounts**", async (r) => {
        const req = r.request(); const m = req.method(); const id = req.url().split("/accounts/")[1];
        if (m === "GET") return r.fulfill({ json: { accounts } });
        sent.push(`${m} ${id} ${req.postData() ?? ""}`);
        if (m === "PATCH") { const { label } = JSON.parse(req.postData()!); accounts = accounts.map((a) => (a.id === id ? { ...a, label } : a)); return r.fulfill({ json: { account: accounts.find((a) => a.id === id) } }); }
        accounts = accounts.map((a) => (a.id === id ? { ...a, signedIn: false } : a));
        return r.fulfill({ status: 204, body: "" });
      });
      await page.route("**/api/providers/claude", async (r) => {
        const req = r.request(); if (req.method() !== "PUT") return r.fallback();
        sent.push(`PUT ${req.postData()}`);
        const { label } = JSON.parse(req.postData()!); accounts = [...accounts, { id: "c".repeat(32), providerId: "claude", label, signedIn: true, kind: "oauth", addedAt: "2026-12-03T00:00:00Z" }];
        return r.fulfill({ status: 204, body: "" });
      });
      await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), loc);
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${srv.base()}/settings/providers`);
      const panel = page.getByTestId("provider-accounts-claude");
      await expect(panel).toBeVisible();
      await expect(panel.locator(`[data-testid^="account-claude-"]`)).toHaveCount(2);
      const noScroll = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
      expect(await noScroll()).toBe(true);
      await panel.screenshot({ path: test.info().outputPath(`list-${loc}-${width}.png`) });
      // #94: the other locales and widths check the list and layout only; rename, add and sign out run once, in en at 1280. [automapal-orcie-frontend]
      if (loc !== "en" || width !== 1280) return;

      await page.getByTestId(`account-rename-${B}`).click();
      await page.getByTestId(`account-rename-input-${B}`).fill("Client");
      await page.getByTestId(`account-rename-save-${B}`).click();
      await expect(page.getByTestId(`account-claude-${B}`)).toContainText("Client");

      await page.getByTestId("account-add-claude").click();
      await page.getByTestId("account-add-input-claude").fill("Team");
      await page.getByTestId("account-add-next-claude").click();
      await expect(page.getByTestId("account-add-flow-claude")).toBeVisible();
      await panel.screenshot({ path: test.info().outputPath(`add-${loc}-${width}.png`) });
      await page.getByTestId("claude-token").focus();
      await page.keyboard.insertText(TOKEN);
      await page.getByTestId("claude-token-save").click();
      await expect(panel.locator(`[data-testid^="account-claude-"]`)).toHaveCount(3);

      await page.getByTestId(`account-signout-${B}`).click();
      await panel.screenshot({ path: test.info().outputPath(`signout-${loc}-${width}.png`) });
      await page.getByTestId(`account-signout-confirm-${B}`).click();
      await expect(page.getByTestId(`account-signout-${B}`)).toHaveCount(0);
      expect(await noScroll()).toBe(true);
      expect(sent).toEqual([`PATCH ${B} {"label":"Client"}`, `PUT {"token":"${TOKEN}","label":"Team"}`, `DELETE ${B} `]);
    }
  });
}
