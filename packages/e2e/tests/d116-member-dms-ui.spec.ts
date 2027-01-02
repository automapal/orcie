import { expect, test, type Page } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

// D116 on the page, real routes, a server of its own: the first owner makes a one-person link that lets the member DM Alvin;
// the member joins with a password and finds Alvin under Agents, with the note that the owner can read the chat; the owner
// sees the chat under Member chats, named by member. At 1280 and 390. Q195 [automapal-orcie-fe-4]: Edit access (and its
// turns-a-day cap) is gone from People (D3667 §4).
const noOverflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

for (const w of [1280, 390]) {
  const srv = ownServer(`qa-d116-member-dms-${w}`);
  test.describe(`member DMs at ${w}`, () => {
    test.beforeAll(async () => { await srv.setup(); });
    test.afterAll(async () => { await srv.teardown(); });

    test(`grant, join and both sidebars at ${w}`, async ({ page, browser }) => {
      const size = { width: w, height: w === 390 ? 844 : 800 };
      const seeded = await srv.control("POST", "/api/test/seed-agent", { name: "Alvin", providerId: "claude", model: "sonnet" });
      expect(seeded.status).toBe(201);
      const alvin = (JSON.parse(seeded.body) as { id: string }).id;
      const { request, cookies, csrf } = await srv.owner();
      await page.context().addCookies(cookies);
      await page.setViewportSize(size);

      // Q195 [automapal-orcie-fe-4]: the link form has no agent list now (a member sees every agent); the link is made through
      // the API with Alvin, as the old picker did.
      const made = await request.post("/api/invite-links", { data: { uses: 1, days: 7, role: "member", canSend: true, rooms: [], agents: [alvin] }, headers: { [CSRF]: csrf } });
      expect(made.status()).toBe(201);
      const path = new URL(((await made.json()) as { url: string }).url).pathname;

      // The member joins (a one-person link lets them in) and finds Alvin under Agents.
      const email = `member${w}@example.test`;
      const ctx = await browser.newContext({ viewport: size });
      const m = await ctx.newPage();
      await m.goto(`${srv.base()}${path}`);
      await m.getByTestId("join-password-email").fill(email);
      await m.getByTestId("join-password-password").fill("member long password");
      await m.getByTestId("join-password-submit").click();
      const mine = m.getByTestId("section-member-direct");
      await expect(mine.getByTestId("conversation-item")).toHaveCount(1);
      await expect(mine).toContainText("Alvin");
      await mine.getByTestId("conversation-item").click();
      await expect(m.getByTestId("member-dm-note")).toContainText("The owner of this Orcie can read this chat.");
      expect(await noOverflow(m)).toBe(0);
      await m.screenshot({ path: test.info().outputPath(`member-dm-${w}.png`) });
      await ctx.close();

      // The owner sees it under Member chats, named by member.
      await page.goto(`${srv.base()}/`);
      const theirs = page.getByTestId("section-member-chats");
      await expect(theirs.getByTestId("member-dm-tag")).toHaveCount(1);
      expect(await noOverflow(page)).toBe(0);
    });
  });
}
