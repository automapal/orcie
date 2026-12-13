import { expect, test } from "@playwright/test";
import { ownServer } from "./own-server";

// Item 5, the guided first run on a fresh Orcie: Get started walks provider → first agent → first message → its answer, each
// checked off from the server's state, at 1280 and 390. The agent runs on the fake provider, which answers at once.
for (const w of [1280, 390]) {
  // A fresh server per width, so each run starts from no agent.
  const srv = ownServer(`qa-first-run-${w}`);
  test.describe(`guided first run (item 5) at ${w}`, () => {
    test.beforeAll(async () => { await srv.setup(); });
    test.afterAll(async () => { await srv.teardown(); });

    test(`agent → first message → answer at ${w}`, async ({ page }) => {
      const { request, csrf, cookies } = await srv.owner();
      await page.context().addCookies(cookies);
      await page.setViewportSize({ width: w, height: w === 390 ? 844 : 800 });
      const step = (id: string) => page.locator(`[data-testid="gs-step"][data-step="${id}"]`);
      const home = async () => {
        await page.goto(`${srv.base()}/`);
        if (w === 390) await page.getByTestId("gs-phone").click();
        await expect(page.getByTestId("get-started")).toBeVisible();
      };
      const name = "Ada";
      const r = await request.post("/api/agents", { data: { name, providerId: "fake" }, headers: { "x-csrf-token": csrf } });
      expect(r.status()).toBe(201);
      const agent = await r.json() as { id: string; dmId: string };
      await home();
      const order = await page.getByTestId("gs-step").evaluateAll((els) => els.map((e) => e.getAttribute("data-step")));
      // The guided four come first (provider only where this Orcie lists providers), then two-factor and rooms.
      expect(order.filter((s) => s !== "provider").slice(0, 3)).toEqual(["hire", "hello", "answer"]);
      await expect(step("hire")).toHaveAttribute("data-done", "true");
      await expect(step("hello")).toContainText(`Send ${name} a first message`);
      await expect(step("hello")).toHaveAttribute("data-done", "false");
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
      await page.screenshot({ path: test.info().outputPath(`first-run-hello-${w}.png`) });
      await page.getByTestId("gs-hello").click();
      await expect(page).toHaveURL(new RegExp(`/c/${agent.dmId}$`));
      await page.getByTestId("composer-input").fill("What can you do for me?");
      await page.getByTestId("composer-input").press("Enter");
      const roles = async () => ((await (await request.get(`/api/conversations/${agent.dmId}/messages`)).json()).messages as { senderRole: string }[]).map((m) => m.senderRole);
      await expect.poll(roles).toContain("agent");
      await home();
      await expect(step("hello")).toHaveAttribute("data-done", "true");
      await expect(step("answer")).toHaveAttribute("data-done", "true");
      await expect(step("answer")).toContainText(`Get ${name}'s answer`);
      await page.screenshot({ path: test.info().outputPath(`first-run-answered-${w}.png`) });
    });
  });
}
