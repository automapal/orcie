import { expect, test } from "@playwright/test";
import { CSRF, signInAsOwner } from "./helpers";

// Owner: "when a room is archived, it should not be visible." Archived rooms leave the sidebar's Rooms and the Ctrl+K jump
// list; the owner gets one folded "Archived (N)" link at the end of Rooms that opens them, and Unarchive brings the room back
// at once. Author: automapal-frontend-dev.
for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  test(`archived rooms are hidden, with the owner's Archived link, at ${w}`, async ({ page }) => {
    const session = await signInAsOwner(page.request);
    const title = `Old project ${w} ${Date.now()}`;
    const made = await page.request.post("/api/rooms", { data: { title, agentIds: [] }, headers: { [CSRF]: session.csrfToken } });
    expect(made.ok()).toBe(true);
    const { id } = (await made.json()) as { id: string };
    expect((await page.request.patch(`/api/rooms/${id}`, { data: { archived: true }, headers: { [CSRF]: session.csrfToken } })).ok()).toBe(true);
    await page.setViewportSize({ width: w, height: h });
    await page.goto("/");
    const rooms = page.getByTestId("section-rooms");
    await expect(rooms).toBeVisible();
    await expect(rooms.locator(".row").filter({ hasText: title })).toHaveCount(0);
    const toggle = page.getByTestId("archived-toggle");
    await expect(toggle).toHaveText(/^Archived \(\d+\)$/);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    // Not in the jump list either.
    await page.keyboard.press("Control+k");
    await page.getByTestId("quick-switch-input").fill(title);
    await expect(page.locator(".qs-item").filter({ hasText: title })).toHaveCount(0);
    await page.keyboard.press("Escape");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: test.info().outputPath(`archived-rooms-folded-${w}.png`) });
    // The owner opens it from the link, then unarchives it: back in Rooms at once.
    await toggle.click();
    const list = page.getByTestId("archived-list");
    await expect(list).toContainText(title);
    await page.screenshot({ path: test.info().outputPath(`archived-rooms-open-${w}.png`) });
    await list.locator(".row").filter({ hasText: title }).click();
    await expect(page.getByTestId("room-archived")).toBeVisible();
    await page.getByTestId("room-menu").click();
    await page.getByTestId("room-archive").click();
    await expect(page.getByTestId("room-archived")).toHaveCount(0);
    if (w < 700) await page.goto("/");
    await expect(page.getByTestId("section-rooms").locator(".row").filter({ hasText: title })).toHaveCount(1);
    await expect(page.getByTestId("archived-list").filter({ hasText: title })).toHaveCount(0);
  });
}
