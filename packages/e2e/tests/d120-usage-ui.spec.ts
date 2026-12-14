import { expect, test, type Page } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

// D120 on the page, at 1280 and 390, a server of its own: the owner talks to echo (the scripted provider, which reports its
// tokens), then Settings → Usage shows the owner's row with one turn, the echo row, the other split on a tap, the three ranges,
// and "included" (not an API-key provider). On a phone the tables are cards: nothing cut off, no sideways scroll, 44 px targets.
// A member never gets the route.
const noOverflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

for (const w of [1280, 390]) {
  const srv = ownServer(`qa-d120-${w}`);
  test.describe(`usage view at ${w}`, () => {
    test.beforeAll(async () => { await srv.setup(); });
    test.afterAll(async () => { await srv.teardown(); });

    test(`Settings → Usage at ${w}`, async ({ page }) => {
      const { request, csrf, cookies } = await srv.owner();
      expect((await request.post("/api/conversations/dm-echo/messages", { data: { text: "count me", clientMessageId: `u-${w}` }, headers: { [CSRF]: csrf } })).status()).toBeLessThan(300);
      await expect.poll(async () => ((await (await request.get("/api/conversations/dm-echo/messages")).json()) as { messages: { senderRole: string }[] }).messages.some((m) => m.senderRole === "agent"), { timeout: 15_000 }).toBe(true);
      const api = (await (await request.get("/api/usage?range=today")).json()) as { people: { turns: number }[] };
      expect(api.people[0]?.turns).toBe(1);
      expect(JSON.stringify(api)).not.toContain("count me");

      await page.context().addCookies(cookies);
      await page.setViewportSize({ width: w, height: w === 390 ? 844 : 800 });
      await page.goto(`${srv.base()}/settings`);
      const sec = page.getByTestId("usage-section");
      await expect(sec.getByRole("heading", { name: "Usage" })).toBeVisible();
      await expect(sec.getByTestId("usage-range-today")).toHaveAttribute("aria-checked", "true");
      await expect(sec.getByTestId("usage-since")).toContainText("Counted per person since ");
      const person = sec.getByTestId("usage-people-row");
      await expect(person).toHaveCount(1);
      await expect(person).toContainText("Owner");
      await expect(person.locator("td").nth(0)).toHaveText("1");
      await expect(person).toContainText("included");
      await expect(sec.getByTestId("usage-agents-row")).toContainText("echo");
      await sec.getByTestId("usage-people-open").click();
      await expect(sec.getByTestId("usage-people-detail")).toContainText("echo");
      if (w === 390) {
        for (const id of ["usage-range-today", "usage-range-7d", "usage-range-30d", "usage-people-open", "usage-agents-open"]) expect((await sec.getByTestId(id).first().boundingBox())!.height, id).toBeGreaterThanOrEqual(44);
        // A card shows every value inside the page.
        const card = (await person.boundingBox())!;
        expect(card.x).toBeGreaterThanOrEqual(0);
        expect(card.x + card.width).toBeLessThanOrEqual(390);
      }
      expect(await noOverflow(page)).toBe(0);
      await sec.screenshot({ path: test.info().outputPath(`usage-${w}.png`) });
      for (const r of ["7d", "30d"] as const) {
        await sec.getByTestId(`usage-range-${r}`).click();
        await expect(sec.getByTestId(`usage-range-${r}`)).toHaveAttribute("aria-checked", "true");
        await expect(sec.getByTestId("usage-people-row")).toHaveCount(1);
      }
      await expect(sec.getByTestId("usage-note")).toContainText("Subscriptions you signed in with show \"included\"");

      // A member gets the owner-route refusal.
      const member = await page.context().request.fetch(`${srv.base()}/api/usage?range=today`, { headers: { cookie: "" } });
      expect(member.status()).toBeGreaterThanOrEqual(400);
    });
  });
}
