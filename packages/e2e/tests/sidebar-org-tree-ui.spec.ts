import { expect, test } from "@playwright/test";
import { CSRF, raw, serviceToken, signInAsOwner } from "./helpers";

// Owner request (2026-12-16): the sidebar's Agents section follows the org chart. A lead with two reports, one of which has
// its own report, set through the real API; the rows come right under the lead, indented, and the lead's toggle folds them,
// remembered after a reload. At 1280 and 390. Every agent goes back under the owner afterwards, pass or fail.
for (const [width, height] of [[1280, 800], [390, 844]] as const) {
  test(`Agents as the org tree at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    // A fresh hiring hour (10 hires an hour), as profile.spec does, so the specs before this one can't use it up.
    expect((await raw("POST", "/api/test/clock", { authorization: `Bearer ${serviceToken()}` }, JSON.stringify({ advanceMs: 61 * 60 * 1000 }))).status).toBe(200);
    const session = await signInAsOwner(page.request);
    const headers = { [CSRF]: session.csrfToken };
    const tag = `${width}${Math.random().toString(36).slice(2, 5)}`;
    const make = async (name: string, manager = "") => {
      const r = await page.request.post("/api/agents", { data: { name, providerId: "fake" }, headers });
      expect(r.status(), name).toBe(201);
      const id = ((await r.json()) as { id: string }).id;
      if (manager) expect((await page.request.patch(`/api/agents/${id}`, { data: { org: { manager } }, headers })).status()).toBe(200);
      return id;
    };
    const made: string[] = [];
    try {
      const lead = await make(`Tree Lead ${tag}`); made.push(lead);
      const b = await make(`Tree Bea ${tag}`, lead); made.push(b);
      const a = await make(`Tree Al ${tag}`, lead); made.push(a);
      const deep = await make(`Tree Deep ${tag}`, a); made.push(deep);
      await page.goto("/");
      const sec = page.getByTestId("section-direct");
      const rows = sec.locator("li");
      const names = async () => (await rows.locator(".title").allTextContents());
      const mine = (list: string[]) => list.filter((n) => n.includes(tag));
      await expect.poll(async () => mine(await names())).toEqual([`Tree Lead ${tag}`, `Tree Al ${tag}`, `Tree Deep ${tag}`, `Tree Bea ${tag}`]);
      const all = await names();
      const at = all.indexOf(`Tree Lead ${tag}`);
      expect(all.slice(at, at + 4)).toEqual([`Tree Lead ${tag}`, `Tree Al ${tag}`, `Tree Deep ${tag}`, `Tree Bea ${tag}`]); // right under the lead
      const li = (n: string) => sec.locator("li", { has: page.locator(".title", { hasText: n }) });
      await expect(li(`Tree Al ${tag}`)).toHaveAttribute("data-depth", "1");
      await expect(li(`Tree Deep ${tag}`)).toHaveAttribute("data-depth", "2");
      const deepRow = (await li(`Tree Deep ${tag}`).locator(".row").boundingBox())!, leadRow = (await li(`Tree Lead ${tag}`).locator(".row").boundingBox())!;
      expect(deepRow.x).toBeGreaterThan(leadRow.x); // indented
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      const toggle = li(`Tree Lead ${tag}`).getByTestId("org-toggle");
      const box = (await toggle.boundingBox())!;
      if (width < 700) expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.width).toBeGreaterThanOrEqual(24); // the commander's nit: not just a 6px arrow
      expect((await toggle.locator("svg").boundingBox())!.width).toBeGreaterThanOrEqual(16);
      await li(`Tree Lead ${tag}`).scrollIntoViewIfNeeded();
      await page.screenshot({ path: test.info().outputPath(`org-tree-open-${width}.png`) });
      await toggle.click();
      await expect.poll(async () => mine(await names())).toEqual([`Tree Lead ${tag}`]);
      await page.reload();
      await expect.poll(async () => mine(await names())).toEqual([`Tree Lead ${tag}`]); // kept in this browser
      await li(`Tree Lead ${tag}`).scrollIntoViewIfNeeded();
      await page.screenshot({ path: test.info().outputPath(`org-tree-folded-${width}.png`) });
      await li(`Tree Lead ${tag}`).getByTestId("org-toggle").click();
      await expect.poll(async () => mine(await names())).toHaveLength(4);
    } finally {
      for (const id of made) await page.request.patch(`/api/agents/${id}`, { data: { org: { manager: "" } }, headers }).catch(() => undefined);
    }
  });
}
