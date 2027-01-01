// #1444 Settings → Notifications [automapal-orcie-frontend]: the section lists GET /api/me/notifications and a switch turns a
// channel on or off with PUT /api/me/notifications/:id {on}. In en and zh-CN, at 1280 and 390: the switch is reached and
// pressed by keyboard only, the server keeps the change, and a PUT that fails puts the switch back and says so in an alert
// tied to the switch, with focus left on it.
import { expect, test, type Browser, type Page } from "@playwright/test";
import { ownServer } from "./own-server";

const LANGS = ["en", "zh-CN"] as const;
const SIZES = [{ width: 1280, height: 800 }, { width: 390, height: 844 }] as const;
const TEXT = {
  en: { label: "In Orcie", failedOff: "In Orcie couldn't be turned off, so it is still on. Try again.", on: "On", off: "Off" },
  "zh-CN": { label: "在 Orcie 中", failedOff: "在 Orcie 中未能关闭，仍为打开。请重试。", on: "开", off: "关" },
} as const;

const srv = ownServer("fe1444-notifications");

test.describe("#1444 Settings → Notifications", () => {
  test.describe.configure({ mode: "serial", timeout: 90_000 });
  test.beforeAll(async () => { await srv.setup(); });
  test.afterAll(async () => { await srv.teardown(); });

  const serverOn = async () => {
    const { request } = await srv.owner();
    const r = await request.get("/api/me/notifications");
    expect(r.status()).toBe(200);
    return ((await r.json()) as { channels: Array<{ id: string; on: boolean }> }).channels.find((c) => c.id === "inbox")?.on;
  };

  async function open(browser: Browser, lang: (typeof LANGS)[number], viewport: (typeof SIZES)[number]): Promise<Page> {
    const { cookies } = await srv.owner();
    const ctx = await browser.newContext({ viewport });
    await ctx.addInitScript((l) => { try { localStorage.setItem("orcie.locale", l); } catch { /* none */ } }, lang);
    await ctx.addCookies(cookies);
    const page = await ctx.newPage();
    await page.goto(`${srv.base()}/settings/notifications`);
    await expect(page.locator("html")).toHaveAttribute("lang", lang);
    await expect(page.getByTestId("notifications-list")).toBeVisible();
    return page;
  }

  /** Tab from the page title until the switch has focus, as someone using only the keyboard would. */
  async function tabToSwitch(page: Page) {
    // The inbox row's switch: since #2011 a default server also lists the web push channel.
    const sw = page.locator('[data-testid="notifications-row"][data-channel="inbox"]').getByTestId("notifications-switch");
    for (let i = 0; i < 40 && !(await sw.evaluate((e) => e === document.activeElement)); i++) await page.keyboard.press("Tab");
    await expect(sw).toBeFocused();
    return sw;
  }

  for (const lang of LANGS) {
    for (const size of SIZES) {
      test(`${lang} ${size.width}: lists the channel, Space turns it off and on, a failed PUT reverts`, async ({ browser }) => {
        const T = TEXT[lang];
        expect(await serverOn()).toBe(true);
        const page = await open(browser, lang, size);
        const row = page.locator('[data-testid="notifications-row"][data-channel="inbox"]');
        await expect(row).toContainText(T.label);
        await expect(row.getByTestId("notifications-state")).toHaveText(T.on);
        // The switch is named by its label (the channel and its state) and reads as a switch.
        const sw = page.getByRole("switch", { name: new RegExp(T.label) });
        await expect(sw).toBeChecked();
        expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);

        // Keyboard only: Tab to the switch, Space turns it off; the server keeps it; Space again turns it back on.
        await page.getByTestId("settings-title").focus();
        await tabToSwitch(page);
        await page.keyboard.press("Space");
        await expect(sw).not.toBeChecked();
        await expect(row.getByTestId("notifications-state")).toHaveText(T.off);
        await expect.poll(serverOn).toBe(false);
        await expect(sw).toBeFocused();
        await expect(sw).not.toHaveAttribute("aria-disabled"); // the last save has come back; a press while it saves is dropped (#858)
        await page.keyboard.press("Space");
        await expect(sw).toBeChecked();
        await expect.poll(serverOn).toBe(true);

        // A PUT that fails: the switch goes back on, an alert says so and describes the switch, focus stays on it.
        await page.route("**/api/me/notifications/inbox", (route) => route.request().method() === "PUT"
          ? route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "internal" }) })
          : route.continue());
        await expect(sw).not.toHaveAttribute("aria-disabled"); // the last save has come back; a press while it saves is dropped (#858)
        await page.keyboard.press("Space");
        const alert = page.getByRole("alert").filter({ hasText: T.failedOff });
        await expect(alert).toBeVisible();
        await expect(sw).toBeChecked();
        await expect(row.getByTestId("notifications-state")).toHaveText(T.on);
        await expect(sw).toBeFocused();
        await expect(sw).toHaveAttribute("aria-describedby", (await alert.getAttribute("id")) ?? "missing");
        expect(await serverOn()).toBe(true);
        // Once the server answers again, the next press works and the alert goes.
        await page.unroute("**/api/me/notifications/inbox");
        await expect(sw).not.toHaveAttribute("aria-disabled"); // the last save has come back; a press while it saves is dropped (#858)
        await page.keyboard.press("Space");
        await expect(sw).not.toBeChecked();
        await expect(page.getByTestId("notifications-error")).toHaveCount(0);
        await expect.poll(serverOn).toBe(false);
        await expect(sw).not.toHaveAttribute("aria-disabled"); // the last save has come back; a press while it saves is dropped (#858)
        await page.keyboard.press("Space");
        await expect.poll(serverOn).toBe(true);
        await page.context().close();
      });
    }
  }
});
