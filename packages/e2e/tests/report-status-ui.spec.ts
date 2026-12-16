import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// report_status (web side): an agent's own one-line status under its name in the sidebar and at the top of its Profile.
// Until the server sends `report`, the page's agent list is answered with one added to echo; nothing is saved.
const TEXT = "Reviewing the <b>launch</b> copy and the press list for Friday, then the landing page; back on the build after lunch";

for (const [width, height] of [[1280, 800], [390, 844]] as const) {
  test(`report_status at ${width}: under the name in the sidebar, at the top of Profile`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await signInAsOwner(page.request);
    const at = new Date(Date.now() - 5 * 60_000).toISOString();
    await page.route("**/api/agents", async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const res = await route.fetch();
      const body = await res.json() as { agents: { id: string }[] };
      await route.fulfill({ response: res, json: { ...body, agents: body.agents.map((a) => (a.id === "echo" ? { ...a, report: { text: TEXT, at } } : a)) } });
    });
    await page.goto("/");
    const row = page.getByTestId("row-report");
    await expect(row).toHaveCount(1);
    await expect(row).toHaveText(TEXT);
    await expect(row.locator("b")).toHaveCount(0);
    const item = page.locator("[data-testid=conversation-item]", { has: row });
    await expect(item).toHaveAttribute("title", new RegExp(`Reported 5 min ago`));
    const r = (await row.boundingBox())!, i = (await item.boundingBox())!;
    expect(r.x + r.width).toBeLessThanOrEqual(i.x + i.width + 0.5); // cut inside the row
    expect(r.height).toBeLessThan(20); // one line
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await item.scrollIntoViewIfNeeded(); // so a phone shot shows the row with its status
    await expect(row).toBeInViewport();
    await page.screenshot({ path: test.info().outputPath(`report-sidebar-${width}.png`) });
    await item.click();
    await page.getByTestId("edit-profile").click();
    await expect(page.getByTestId("profile-report-text")).toHaveText(TEXT);
    await expect(page.getByTestId("profile-report-when")).toContainText("Reported 5 min ago by echo.");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: test.info().outputPath(`report-profile-${width}.png`) });
    // D124: the owner clears it.
    let cleared = false;
    await page.route("**/api/agents/echo/report", async (r) => {
      if (r.request().method() !== "DELETE") return r.fallback();
      cleared = true;
      await r.fulfill({ status: 204, body: "" });
    });
    await page.getByTestId("profile-report-clear").click();
    await expect(page.getByTestId("profile-report")).toHaveCount(0);
    expect(cleared).toBe(true);
  });
}
