import { expect, test } from "@playwright/test";
import { CSRF, signInAsOwner } from "./helpers";

// D93 Trust (request #87): the owner's "Trusted by you…" line runs on its own full-width row under the header, so on a phone it is
// not squeezed into the title column beside the header buttons (commander's 390 check on f316cce7). The line and the menu have unit
// tests; this checks the layout against the real server at both widths.
for (const size of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
  test(`the trusted line runs full width under the room header at ${size.width}`, async ({ page }) => {
    await page.setViewportSize(size);
    const session = await signInAsOwner(page.request);
    const headers = { [CSRF]: session.csrfToken };
    const agents = (await (await page.request.get("/api/agents")).json()) as { agents: { id: string }[] };
    test.skip(agents.agents.length === 0, "this server has no agent");
    const made = await page.request.post("/api/rooms", { data: { title: `trust ${size.width} ${Date.now().toString(36)}`, agentIds: [agents.agents[0]!.id] }, headers });
    expect(made.status(), await made.text()).toBe(201);
    const room = (await made.json()) as { id: string };
    expect((await page.request.put(`/api/rooms/${room.id}/trust`, { data: {}, headers })).status()).toBe(200);

    await page.goto(`/c/${room.id}`);
    const header = page.locator("header.chat-header");
    const line = page.getByTestId("room-trusted");
    await expect(line).toHaveText("Trusted by you: people's messages here won't limit your agents elsewhere.");
    const h = (await header.boundingBox())!;
    const l = (await line.boundingBox())!;
    const title = (await page.getByTestId("chat-title").boundingBox())!;
    // Its own row: below the title, and nearly as wide as the header (not the ~160px title column at 390).
    expect(l.y).toBeGreaterThanOrEqual(title.y + title.height - 1);
    expect(l.width).toBeGreaterThan(h.width - 40);
    // At most two lines at 390, one at 1280.
    expect(l.height).toBeLessThanOrEqual(size.width < 640 ? 36 : 20);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    await page.screenshot({ path: test.info().outputPath(`trust-header-${size.width}.png`) });

    expect((await page.request.delete(`/api/rooms/${room.id}/trust`, { data: {}, headers })).status()).toBe(200);
    await page.reload();
    await expect(page.getByTestId("chat-title")).toBeVisible();
    await expect(line).toHaveCount(0);
  });
}
