import { expect, test } from "@playwright/test";
import { CSRF, signInAsOwner } from "./helpers";

// #1537 [automapal-orcie-fe-2]: owner: a room that has ended (here a shared room whose host ended it, answered by a route
// mock as in mirror-phone) goes under "Archived (N)", not with the live rooms, at desktop and phone size. Opened from there
// it is still the read-only room with its "ended" line, and a sidebar search still finds it.
for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  test(`an ended room is listed under Archived and opens read-only, at ${w}`, async ({ page }) => {
    const session = await signInAsOwner(page.request);
    const title = `User feedback ${w} ${Date.now()}`;
    const made = await page.request.post("/api/rooms", { data: { title, agentIds: [] }, headers: { [CSRF]: session.csrfToken } });
    expect(made.ok()).toBe(true);
    const { id } = (await made.json()) as { id: string };
    await page.route("**/api/conversations", async (r) => {
      if (r.request().method() !== "GET") return r.fallback();
      const res = await r.fetch();
      const body = await res.json() as { conversations: { id: string }[] };
      await r.fulfill({ response: res, json: { ...body, conversations: body.conversations.map((c) => (c.id === id
        ? { ...c, mirror: { hostOrg: "Acme", state: "ended", ended: "room_ended", agents: [], hostActivity: [] } } : c)) } });
    });
    await page.route(`**/api/conversations/${id}/messages**`, (r) => (r.request().method() === "GET" ? r.fulfill({ json: { messages: [] } }) : r.fallback()));
    await page.setViewportSize({ width: w, height: h });
    await page.goto("/");
    const rooms = page.getByTestId("section-rooms");
    await expect(rooms).toBeVisible();
    await expect(rooms.locator(".row").filter({ hasText: title })).toHaveCount(0);
    const toggle = page.getByTestId("archived-toggle");
    await expect(toggle).toHaveText(/^Archived \(\d+\)$/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: test.info().outputPath(`ended-rooms-folded-${w}.png`) });
    // A search finds it, in the Archived list, which opens by itself.
    await page.getByTestId("sidebar-search").fill(title);
    if (w >= 700) {
      await expect(page.getByTestId("archived-list")).toContainText(title);
      await page.getByTestId("sidebar-search").fill("");
    } else {
      // On a phone the search box opens the quick switcher, which still lists it.
      const input = page.getByTestId("quick-switch-input");
      if (await input.isVisible()) {
        await input.fill(title);
        await expect(page.locator(".qs-item").filter({ hasText: title })).toHaveCount(1);
        await page.keyboard.press("Escape");
      } else {
        await expect(page.getByTestId("archived-list")).toContainText(title);
        await page.getByTestId("sidebar-search").fill("");
      }
    }
    if (await page.getByTestId("archived-list").count() === 0) await toggle.click();
    const list = page.getByTestId("archived-list");
    await expect(list).toContainText(title);
    await page.screenshot({ path: test.info().outputPath(`ended-rooms-open-${w}.png`) });
    await list.locator(".row").filter({ hasText: title }).click();
    await expect(page.getByTestId("mirror-line")).toContainText("The host ended this shared room.");
    await expect(page.getByTestId("mirror-composer-input")).toHaveCount(0);
    await expect(page.getByTestId("composer-input")).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: test.info().outputPath(`ended-rooms-room-${w}.png`) });
  });
}
