import { expect, test } from "@playwright/test";
import { CSRF, signInAsOwner } from "./helpers";

// D106 part 4: an agent's Profile lists the rooms it is in (from the conversation list), and a room opens from there.
for (const [width, height] of [[1280, 800], [390, 844]] as const) {
  test(`echo's Profile lists its rooms at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const session = await signInAsOwner(page.request);
    const title = `Rooms ${width} ${Date.now().toString(36)}`;
    const made = await page.request.post("/api/rooms", { data: { title, agentIds: ["echo"] }, headers: { [CSRF]: session.csrfToken } });
    expect(made.status()).toBe(201);
    const room = await made.json() as { id: string };
    const purpose = "Plan the spring launch with the whole team, step by step, until every open item is closed";
    expect((await page.request.patch(`/api/rooms/${room.id}`, { data: { purpose }, headers: { [CSRF]: session.csrfToken } })).status()).toBe(200);
    const echo = ((await (await page.request.get("/api/agents")).json()) as { agents: { id: string; dmId: string }[] }).agents.find((a) => a.id === "echo")!;
    await page.goto(`/c/${echo.dmId}`);
    await page.getByTestId("edit-profile").click();
    const rooms = page.getByTestId("profile-rooms");
    const row = rooms.locator(`[data-testid=profile-room][data-id="${room.id}"]`);
    await expect(row).toHaveText(`# ${title}`);
    await row.scrollIntoViewIfNeeded();
    const line = rooms.locator(`li:has([data-id="${room.id}"]) [data-testid=profile-room-purpose]`);
    await expect(line).toHaveText(purpose);
    await expect(line).toHaveAttribute("title", purpose);
    const lb = (await line.boundingBox())!;
    expect(lb.x + lb.width).toBeLessThanOrEqual(width);
    expect(lb.height).toBeLessThan(30);
    const box = await row.boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(width < 700 ? 44 : 32);
    // Rows don't overlap: each starts at or below the previous one's bottom.
    const boxes = await rooms.getByTestId("profile-room").evaluateAll((els) => els.map((e) => { const b = e.getBoundingClientRect(); return { top: b.top, bottom: b.bottom }; }));
    for (let i = 1; i < boxes.length; i++) expect(boxes[i]!.top).toBeGreaterThanOrEqual(boxes[i - 1]!.bottom - 0.5);
    await page.screenshot({ path: test.info().outputPath(`profile-rooms-${width}.png`) });
    await row.click();
    await expect(page).toHaveURL(new RegExp(`/c/${room.id}$`));
    await expect(page.getByTestId("profile-form")).toBeHidden();
  });
}
