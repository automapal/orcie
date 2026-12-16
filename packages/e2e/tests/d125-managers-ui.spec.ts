import { expect, test, type Page } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

// D125 on the page (Author: automapal-frontend-dev), real routes, a server of its own: a member joins through a one-person link;
// on the Org chart the owner picks them in Dev's "Reports to", confirms the list of what they gain (Dev and the QA under it), and
// the member's card stands over both. People says what they manage, and the member's GET /api/org lists both. At 1280 and 390.
const noOverflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

for (const w of [1280, 390]) {
  const srv = ownServer(`fe-d125-managers-${w}`);
  test.describe(`people as managers at ${w}`, () => {
    test.beforeAll(async () => { await srv.setup(); });
    test.afterAll(async () => { await srv.teardown(); });

    test(`set a person as manager, confirm, see it at ${w}`, async ({ page, browser }) => {
      const size = { width: w, height: w === 390 ? 844 : 800 };
      const { request, csrf, cookies } = await srv.owner();
      const headers = { [CSRF]: csrf };
      const make = async (name: string, manager = "") => {
        const r = await request.post("/api/agents", { data: { name, providerId: "fake" }, headers });
        expect(r.status(), name).toBe(201);
        const id = ((await r.json()) as { id: string }).id;
        if (manager) expect((await request.patch(`/api/agents/${id}`, { data: { org: { manager } }, headers })).status()).toBe(200);
        return id;
      };
      const dev = await make("Dev");
      const qa = await make("QA", dev);
      await page.context().addCookies(cookies);
      await page.setViewportSize(size);

      // A member joins through a one-person link.
      await page.goto(`${srv.base()}/people`);
      const links = page.getByTestId("invite-links");
      await links.getByTestId("link-new").click();
      await links.getByTestId("access-role-member").click();
      await links.getByTestId("link-create").click();
      const path = new URL(await links.getByTestId("link-url").inputValue()).pathname;
      await links.getByTestId("link-done").click();
      const ctx = await browser.newContext({ viewport: size });
      const m = await ctx.newPage();
      await m.goto(`${srv.base()}${path}`);
      await m.getByTestId("join-password-email").fill(`pat${w}@example.test`);
      await m.getByTestId("join-password-password").fill("member long password");
      await m.getByTestId("join-password-submit").click();
      await expect(m.getByTestId("conversation-list")).toBeVisible();
      expect(((await (await m.request.get(`${srv.base()}/api/org`)).json()) as { agents: unknown[] }).agents).toEqual([]);

      // The owner makes them Dev's manager on the Org chart, and confirms what they gain.
      await page.goto(`${srv.base()}/org`);
      const card = (id: string) => page.locator(`li:has(> .onode-card [data-testid="org-node"][data-id="${id}"])`);
      await card(dev).getByTestId("org-edit").first().click();
      const select = page.getByTestId("org-manager");
      const person = await select.locator("optgroup[label=People] option").first().getAttribute("value");
      expect(person).toMatch(/^person:/);
      await select.selectOption(person!);
      await page.getByTestId("org-save").click();
      const confirm = page.getByTestId("org-confirm");
      await expect(confirm.getByTestId("org-confirm-agents").locator("li")).toHaveText(["Dev", "QA"]);
      expect(await noOverflow(page)).toBe(0);
      await page.screenshot({ path: test.info().outputPath(`d125-confirm-${w}.png`) });
      await page.getByTestId("org-confirm-yes").click();
      await expect(page.getByTestId("org-form")).toHaveCount(0);
      const pat = page.getByTestId("org-person");
      await expect(pat).toHaveCount(1);
      await expect(pat).toContainText("manages 2 agents"); // Dev and the QA under it
      await expect(page.locator(`li:has(> .onode-card [data-testid="org-person"]) [data-testid="org-node"]`)).toHaveCount(2); // Dev and QA under them
      expect(await noOverflow(page)).toBe(0);
      await page.screenshot({ path: test.info().outputPath(`d125-chart-${w}.png`), fullPage: true });

      // People says what they manage; the member's own list has both.
      await page.goto(`${srv.base()}/people`);
      await expect(page.getByTestId("person-manages")).toHaveText("Manages 2 agents: Dev, QA. They can message them. Change it with Reports to on the Org chart.");
      await page.screenshot({ path: test.info().outputPath(`d125-people-${w}.png`), fullPage: true });
      const mine = ((await (await m.request.get(`${srv.base()}/api/org`)).json()) as { agents: { id: string }[] }).agents.map((a) => a.id).sort();
      expect(mine).toEqual([dev, qa].sort());

      // Back to You: nothing to confirm, the person card goes.
      await page.goto(`${srv.base()}/org`);
      await card(dev).getByTestId("org-edit").first().click();
      await page.getByTestId("org-manager").selectOption("");
      await page.getByTestId("org-save").click();
      await expect(page.getByTestId("org-form")).toHaveCount(0);
      await expect(page.getByTestId("org-person")).toHaveCount(0);
      await ctx.close();
    });
  });
}
