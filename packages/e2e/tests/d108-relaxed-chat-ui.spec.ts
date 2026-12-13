import { expect, test, type Page } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

// D108 on the page, real routes, a server of its own (the whole-Orcie switch is per install): with the switch off a chat
// shows nothing; with it on, a DM reads "Relaxed here", is kept guarded straight away, and going back to relaxed asks first
// with the risk. A chat set relaxed while the switch is off reads inactive. Every change is audited. At 1280 and 390.
const noOverflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

for (const w of [1280, 390]) {
  const srv = ownServer(`qa-d108-relaxed-${w}`);
  test.describe(`relaxed per chat at ${w}`, () => {
    test.beforeAll(async () => { await srv.setup(); });
    test.afterAll(async () => { await srv.teardown(); });

    test(`a DM's relaxed mode at ${w}`, async ({ page }) => {
      const seeded = await srv.control("POST", "/api/test/seed-agent", { name: "Alvin", providerId: "claude", model: "sonnet" });
      expect(seeded.status).toBe(201);
      const { request, csrf, cookies } = await srv.owner();
      const alvin = ((await (await request.get("/api/agents")).json()) as { agents: { name: string; dmId: string }[] }).agents.find((a) => a.name === "Alvin")!;
      await page.context().addCookies(cookies);
      await page.setViewportSize({ width: w, height: w === 390 ? 844 : 800 });
      const chat = `${srv.base()}/c/${alvin.dmId}`;

      await page.goto(chat);
      await expect(page.getByTestId("composer-input")).toBeVisible();
      await expect(page.getByTestId("chat-relaxed")).toHaveCount(0);

      expect((await request.put("/api/safety/relaxed", { data: { on: true }, headers: { [CSRF]: csrf } })).status()).toBe(200);
      await page.goto(chat);
      const bar = page.getByTestId("chat-relaxed");
      await expect(bar.getByTestId("chat-relaxed-state")).toContainText("Relaxed here");
      await bar.getByTestId("chat-relaxed-change").click();
      await bar.getByTestId("chat-relaxed-off").check();
      await bar.getByTestId("chat-relaxed-save").click();
      await expect(bar.getByTestId("chat-relaxed-state")).toContainText("Always guarded");

      await bar.getByTestId("chat-relaxed-change").click();
      await bar.getByTestId("chat-relaxed-default").check();
      await bar.getByTestId("chat-relaxed-save").click();
      await expect(bar.getByTestId("chat-relaxed-confirm")).toContainText("Web pages and files");
      expect(await noOverflow(page)).toBe(0);
      await bar.screenshot({ path: test.info().outputPath(`relaxed-confirm-${w}.png`) });
      await bar.getByTestId("chat-relaxed-confirm-yes").click();
      await expect(bar.getByTestId("chat-relaxed-state")).toContainText("Relaxed here");

      // Set relaxed, then the master switch off: the setting stays and reads inactive.
      expect((await request.put(`/api/conversations/${alvin.dmId}/relaxed`, { data: { mode: "on" }, headers: { [CSRF]: csrf } })).status()).toBe(200);
      expect((await request.put("/api/safety/relaxed", { data: { on: false }, headers: { [CSRF]: csrf } })).status()).toBe(200);
      await page.goto(chat);
      await expect(page.getByTestId("chat-relaxed-state")).toContainText("Inactive: relaxed mode is off for this Orcie");
      expect(await noOverflow(page)).toBe(0);
      await page.screenshot({ path: test.info().outputPath(`relaxed-inactive-${w}.png`) });

      const audit = JSON.stringify(await (await request.get("/api/audit?kind=conversation.")).json());
      expect(audit).toContain("default -> off");
      expect(audit).toContain("off -> default");
    });
  });
}
