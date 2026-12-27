import { expect, test, type Page } from "@playwright/test";
import { ownServer } from "./own-server";

// #1440 slice 5 on the page [automapal-orcie-fe-2]: a member (not the owner) links and unlinks their own plugin account in
// Settings → Notifications (plugins-settings-ui.md §6). The §8 link routes are mocked: GET /api/me/notifications gets one
// plugin channel with `link`, POST …/link answers an https address, and that address answers a 302 back to
// /settings/notifications?link=…&result=…, as core's return route will. Checks the round trip, the address being cleaned,
// the focused note, a plugin's own code in brackets, an http address being refused before any redirect, and Unlink.
const srv = ownServer("fe2-1440-link-account");
const ID = "chatapp:notify";
const PLUGIN = "https://chat.example.test";

async function joinAsMember(page: Page, browser: import("@playwright/test").Browser) {
  const { cookies } = await srv.owner();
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
  await m.getByTestId("join-password-email").fill("lin@example.test");
  await m.getByTestId("join-password-password").fill("member long password");
  await m.getByTestId("join-password-submit").click();
  await expect(m.getByTestId("conversation-list")).toBeVisible();
  const session = (await (await m.request.get(`${srv.base()}/api/session`)).json()) as { role: string };
  expect(session.role).toBe("member");
  return { ctx, m };
}

test.describe("link my account", () => {
  test.beforeAll(async () => { await srv.setup(); });
  test.afterAll(async () => { await srv.teardown(); });

  test("a member links, sees a refusal with the plugin's code, and unlinks", async ({ page, browser }) => {
    const { ctx, m } = await joinAsMember(page, browser);
    const state = { linked: false, url: `${PLUGIN}/oauth?state=s1`, back: "result=ok" };
    const calls: string[] = [];

    // GET: the real list plus one plugin channel with a link flow.
    await m.route("**/api/me/notifications", async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      const real = (await (await route.fetch()).json()) as { channels: unknown[] };
      await route.fulfill({ json: { channels: [...real.channels, { id: ID, label: "ChatApp", on: false, link: { linked: state.linked } }] } });
    });
    await m.route(`**/api/me/notifications/${encodeURIComponent(ID)}/link`, async (route) => {
      const method = route.request().method();
      calls.push(method);
      if (method === "POST") return route.fulfill({ json: { url: state.url } });
      if (method === "DELETE") { state.linked = false; return route.fulfill({ json: { linked: false } }); }
      return route.fallback();
    });
    // The plugin's page: send the member straight back, as after they approve on the plugin's side.
    await m.route(`${PLUGIN}/**`, async (route) => {
      if (state.back === "result=ok") state.linked = true;
      await route.fulfill({ status: 302, headers: { location: `${srv.base()}/settings/notifications?link=${encodeURIComponent(ID)}&${state.back}` } });
    });

    await m.goto(`${srv.base()}/settings/notifications`);
    const row = m.locator(`[data-testid="notifications-row"][data-channel="${ID}"]`);
    await expect(row.getByTestId("notifications-link-state")).toHaveAttribute("data-linked", "false");
    await expect(row).toContainText("Link your account first, or this channel can't reach you.");
    await expect(m.locator('[data-testid="notifications-row"][data-channel="inbox"]').getByTestId("notifications-link-state")).toHaveCount(0);

    // Link with the keyboard: off to the plugin, back to a cleaned address and a focused status.
    await row.getByTestId("notifications-link").focus();
    await m.keyboard.press("Enter");
    await expect(m).toHaveURL(`${srv.base()}/settings/notifications`);
    const note = m.getByTestId("notifications-link-note");
    await expect(note).toHaveAttribute("role", "status");
    await expect(note).toHaveText("Your ChatApp account is linked.");
    await expect(note).toBeFocused();
    await expect(row.getByTestId("notifications-link-state")).toHaveAttribute("data-linked", "true");
    await m.screenshot({ path: test.info().outputPath("fe2-1440-linked.png") });

    // Unlink is one step; focus goes to Link my account.
    await row.getByTestId("notifications-unlink").click();
    await expect(row.getByTestId("notifications-link-state")).toHaveAttribute("data-linked", "false");
    await expect(note).toHaveText("Your ChatApp account is unlinked.");
    await expect(row.getByTestId("notifications-link")).toBeFocused();

    // The plugin refuses with its own code: the generic words and the code in brackets, as an alert.
    state.back = "result=refused&code=plugin_denied";
    await row.getByTestId("notifications-link").click();
    await expect(m).toHaveURL(`${srv.base()}/settings/notifications`);
    await expect(note).toHaveAttribute("role", "alert");
    await expect(note).toHaveText("ChatApp couldn't link your account. Try again. [plugin_denied]");
    await expect(m.getByTestId("notifications-link-code")).toHaveText("[plugin_denied]");
    await expect(note).toBeFocused();
    await m.screenshot({ path: test.info().outputPath("fe2-1440-refused.png") });

    // An http address is never followed.
    state.url = "http://chat.example.test/oauth";
    const before = calls.length;
    await row.getByTestId("notifications-link").click();
    await expect(m.getByTestId("notifications-link-error")).toHaveText("ChatApp couldn't link your account. Try again.");
    expect(calls.length).toBe(before + 1);
    await expect(m).toHaveURL(`${srv.base()}/settings/notifications`);
    expect(calls.filter((c) => c === "DELETE")).toHaveLength(1);
    await ctx.close();
  });
});
