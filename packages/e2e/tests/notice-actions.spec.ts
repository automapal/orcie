import { expect, test } from "@playwright/test";
import { ownServer, type OwnServer } from "./own-server";

// Commander item 3b: a failed turn's notice gives the owner the real reason and its one action, on a real server (scripted fake
// provider failures). container_down -> agent-container-down with "Restart <agent>"; provider_limit -> provider-limit, no button.
test.describe("failed-turn notices on a real server", () => {
  test.describe.configure({ mode: "serial" });
  let s: OwnServer;
  test.beforeAll(async () => { s = ownServer("notice-actions"); await s.setup(); });
  test.afterAll(async () => { await s?.teardown(); });

  test("container down: the notice says so and Restart restarts it; a provider limit has no button (390 and 1280)", async ({ page }) => {
    const o = await s.owner();
    const post = (route: string, data: unknown) => o.request.post(route, { data, headers: { "x-csrf-token": o.csrf } });
    const made = await post("/api/agents", { name: "Bella", providerId: "fake" });
    expect(made.status(), await made.text()).toBe(201);
    const bella = (await made.json()) as { id: string; dmId: string };
    const fail = async (kind: string, id: string) => {
      expect((await s.control("POST", "/api/test/script", { replies: [{ fail: kind }] })).status).toBe(200);
      expect((await post(`/api/conversations/${bella.dmId}/messages`, { text: `hello ${id}`, clientMessageId: id })).status()).toBeLessThan(300);
    };
    await fail("container_down", "n1");
    let restarted = false;
    await page.route(`**/api/agents/${bella.id}/restart`, async (r) => { restarted = true; await r.fulfill({ json: {} }); });
    await page.context().addCookies(o.cookies);
    for (const w of [390, 1280]) {
      await page.setViewportSize({ width: w, height: w === 390 ? 844 : 800 });
      await page.goto(`${s.base()}/c/${bella.dmId}`);
      const btn = page.getByTestId("notice-action");
      await expect(btn).toHaveText("Restart Bella", { timeout: 20_000 });
      await expect(btn).toHaveAttribute("data-kind", "restart");
      if (w === 390) expect((await btn.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
      await page.screenshot({ path: test.info().outputPath(`notice-restart-${w}.png`) });
    }
    await page.getByTestId("notice-action").click();
    await expect.poll(() => restarted).toBe(true);
    await expect(page.getByTestId("flash")).toContainText("Bella is restarting");
    await fail("provider_limit", "n2");
    await expect.poll(async () => {
      const ms = ((await (await o.request.get(`/api/conversations/${bella.dmId}/messages`)).json()) as { messages: Array<{ noticeCode?: string }> }).messages;
      return ms.map((m) => m.noticeCode).filter(Boolean).join(",");
    }, { timeout: 20_000 }).toContain("provider-limit");
    await page.reload();
    await expect(page.getByTestId("notice-action")).toHaveCount(1); // only the container-down one
  });
});
