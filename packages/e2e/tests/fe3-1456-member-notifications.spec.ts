import { expect, test } from "@playwright/test";
import { ownServer } from "./own-server";

// #1456 on the page, real routes, a server of its own [automapal-orcie-fe-3]: a member (not the owner) opens Settings from the
// sidebar, sees a Settings page that lists only Security and Notifications, and turns the "In Orcie" channel off with the keyboard. Their own
// GET /api/me/notifications then says it is off, and a reload keeps it off. Fails on main, where Settings is owner-only: a
// member has no Settings row and /settings shows the owner-only card.
const srv = ownServer("fe3-1456-member-notifications");
test.describe("member notification settings", () => {
  test.beforeAll(async () => { await srv.setup(); });
  test.afterAll(async () => { await srv.teardown(); });

  test("a member sees only Security and Notifications in Settings and turns a channel off", async ({ page, browser }) => {
    const { cookies } = await srv.owner();

    // A member link from the owner's People page; the member joins with a password.
    await page.context().addCookies(cookies);
    await page.goto(`${srv.base()}/people`);
    const links = page.getByTestId("invite-links");
    await links.getByTestId("link-new").click();
    await links.getByTestId("access-role-member").click();
    await links.getByTestId("link-create").click();
    const path = new URL(await links.getByTestId("link-url").inputValue()).pathname;
    await links.getByTestId("link-done").click();
    const ctx = await browser.newContext();
    const m = await ctx.newPage();
    await m.goto(`${srv.base()}${path}`);
    await m.getByTestId("join-password-email").fill("sam@example.test");
    await m.getByTestId("join-password-password").fill("member long password");
    await m.getByTestId("join-password-submit").click();
    await expect(m.getByTestId("conversation-list")).toBeVisible();
    const session = (await (await m.request.get(`${srv.base()}/api/session`)).json()) as { role: string };
    expect(session.role).toBe("member");

    // The sidebar's Settings row opens Settings with Security (their own devices, #1660 slice 3) and Notifications as its only
    // sections; no People row, no owner-only card.
    await expect(m.getByTestId("open-people")).toHaveCount(0);
    await m.getByTestId("open-settings").click();
    await expect(m).toHaveURL(/\/settings(\/notifications)?$/);
    await expect(m.getByTestId("owner-only-page")).toHaveCount(0);
    await expect(m.locator('[data-testid^="settings-nav-"]')).toHaveCount(2);
    await expect(m.getByTestId("settings-nav-security")).toHaveCount(1);
    await expect(m.getByTestId("settings-nav-notifications")).toHaveAttribute("aria-current", "page");
    await expect(m.getByTestId("settings-section-notifications")).toBeVisible();

    // Keyboard: focus the In Orcie switch and press Space.
    const sw = m.locator('[data-testid="notifications-row"][data-channel="inbox"]').getByTestId("notifications-switch");
    await expect(sw).toBeChecked();
    await sw.focus();
    await m.keyboard.press("Space");
    await expect(sw).not.toBeChecked();

    // The server took it for this member, and a reload shows it off.
    await expect.poll(async () => {
      const r = await m.request.get(`${srv.base()}/api/me/notifications`);
      expect(r.status()).toBe(200);
      const channels = ((await r.json()) as { channels: { id: string; on: boolean }[] }).channels;
      return channels.find((c) => c.id === "inbox")?.on;
    }).toBe(false);
    await m.reload();
    await expect(m.locator('[data-testid="notifications-row"][data-channel="inbox"]').getByTestId("notifications-switch")).not.toBeChecked();
    await m.screenshot({ path: test.info().outputPath("fe3-1456-member-notifications.png") });
    await ctx.close();
  });
});
