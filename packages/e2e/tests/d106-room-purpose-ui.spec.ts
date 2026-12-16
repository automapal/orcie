import { expect, test } from "@playwright/test";
import { CSRF, signInAsOwner } from "./helpers";

// D106 purpose line (web side): the owner types a purpose in the room menu; it shows as one line under the room name.
// Until the server stores `purpose`, the page's own room list and PATCH are answered with it added, so this checks the
// page: what it sends, and how the line fits at desktop and phone sizes.
// Near the 200 limit, so it is cut at 1280 as well as 390 on any font; the tap check below asserts only when it was cut.
const LONG = "Plan the spring launch: copy, the landing page, the press list and the partner emails, with a weekly check-in every Monday morning and a short written update for the whole team every Friday afternoon";

for (const [width, height] of [[1280, 800], [390, 844]] as const) {
  test(`room purpose at ${width}: set in the menu, one line under the name`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const session = await signInAsOwner(page.request);
    const title = `Purpose ${width} ${Date.now().toString(36)}`;
    const made = await page.request.post("/api/rooms", { data: { title, agentIds: ["echo"] }, headers: { [CSRF]: session.csrfToken } });
    expect(made.status()).toBe(201);
    const room = await made.json() as { id: string };
    let stored: string | undefined;
    const sent: unknown[] = [];
    await page.route("**/api/conversations", async (route) => {
      const res = await route.fetch();
      const body = await res.json() as { conversations: { id: string }[] };
      await route.fulfill({ response: res, json: { ...body, conversations: body.conversations.map((c) => (c.id === room.id && stored ? { ...c, purpose: stored } : c)) } });
    });
    await page.route(`**/api/rooms/${room.id}`, async (route) => {
      if (route.request().method() !== "PATCH") return route.fallback();
      const b = route.request().postDataJSON() as { purpose?: string };
      sent.push(b);
      stored = b.purpose || undefined;
      const conv = ((await (await page.request.get("/api/conversations")).json()) as { conversations: { id: string }[] }).conversations.find((c) => c.id === room.id)!;
      await route.fulfill({ status: 200, json: { ...conv, ...(stored ? { purpose: stored } : {}) } });
    });
    await page.goto(`/c/${room.id}`);
    await expect(page.getByTestId("room-purpose-line")).toHaveCount(0);
    await page.getByTestId("room-menu").click();
    const box = page.getByTestId("room-purpose");
    const panel = await page.getByTestId("room-menu-panel").boundingBox();
    expect(panel!.x).toBeGreaterThanOrEqual(0);
    expect(panel!.x + panel!.width).toBeLessThanOrEqual(width);
    await page.screenshot({ path: test.info().outputPath(`room-purpose-menu-${width}.png`) });
    await box.fill("line one\tline two");
    await expect(page.getByTestId("room-purpose-save")).toBeDisabled();
    await box.fill(`  ${LONG}  `);
    await page.getByTestId("room-purpose-save").click();
    await expect.poll(() => sent).toEqual([{ purpose: LONG }]);
    await page.keyboard.press("Escape");
    const line = page.getByTestId("room-purpose-line");
    await expect(line).toHaveText(LONG);
    await expect(line).toHaveAttribute("title", LONG);
    const b = await line.boundingBox();
    expect(b!.x + b!.width).toBeLessThanOrEqual(width);
    expect(b!.height).toBeLessThan(width < 700 ? 44 : 30); // one line on desktop, two at most on a phone, then cut
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: test.info().outputPath(`room-purpose-${width}.png`) });
    const cut = await line.evaluate((e) => e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1);
    if (width < 700) expect(cut, "199 characters always wrap past two lines at 390").toBe(true); // so the open check never goes vacuous
    await line.click(); // a cut purpose opens in full on a tap
    await expect(line).toHaveAttribute("aria-expanded", "true");
    if (cut) {
      const open = (await line.boundingBox())!.height;
      expect(open).toBeGreaterThan(b!.height);
      expect(await line.evaluate((e) => e.scrollHeight <= e.clientHeight + 1)).toBe(true); // all of it shows
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: test.info().outputPath(`room-purpose-open-${width}.png`) });
    await line.click();
    await page.getByTestId("room-menu").click();
    await box.fill("");
    await expect(page.getByTestId("room-purpose-save")).toHaveText("Clear");
    await page.getByTestId("room-purpose-save").click();
    await expect.poll(() => sent.length).toBe(2);
    expect(sent[1]).toEqual({ purpose: "" });
    await page.keyboard.press("Escape");
    await expect(line).toHaveCount(0);
  });
}
