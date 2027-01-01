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
    // The jump list still finds it, marked Archived (#1639 gaps, #1895). [automapal-commander]
    await page.keyboard.press("Control+k");
    await page.getByTestId("quick-switch-input").fill(title);
    await expect(page.locator(".qs-item").filter({ hasText: title })).toHaveCount(1);
    await expect(page.locator(".qs-item").filter({ hasText: title })).toContainText("Archived");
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

// QA-2 on f60015cb: the pickers too. An archived room with echo in it is in neither echo's Profile rooms nor the People
// invite's room choices; its live twin is in both.
test("archived rooms are left out of the agent's rooms and the invite picker", async ({ page }) => {
  const session = await signInAsOwner(page.request);
  const stamp = Date.now().toString(36);
  const mk = async (title: string) => (await (await page.request.post("/api/rooms", { data: { title, agentIds: ["echo"] }, headers: { [CSRF]: session.csrfToken } })).json()) as { id: string };
  const live = await mk(`Live pick ${stamp}`), old = await mk(`Archived pick ${stamp}`);
  expect((await page.request.patch(`/api/rooms/${old.id}`, { data: { archived: true }, headers: { [CSRF]: session.csrfToken } })).ok()).toBe(true);
  const echo = ((await (await page.request.get("/api/agents")).json()) as { agents: { id: string; dmId: string }[] }).agents.find((a) => a.id === "echo")!;
  await page.goto(`/c/${echo.dmId}`);
  await page.getByTestId("edit-profile").click();
  const rooms = page.getByTestId("profile-rooms");
  await expect(rooms.locator(`[data-testid=profile-room][data-id="${live.id}"]`)).toHaveCount(1);
  await expect(rooms.locator(`[data-testid=profile-room][data-id="${old.id}"]`)).toHaveCount(0);
  await page.goto("/people");
  await page.getByTestId("invite-new").click();
  const choices = page.locator("label").filter({ has: page.getByTestId("access-room") });
  await expect(choices.filter({ hasText: `Live pick ${stamp}` })).toHaveCount(1);
  await expect(choices.filter({ hasText: `Archived pick ${stamp}` })).toHaveCount(0);
});
