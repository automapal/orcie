import { expect, test, type Page } from "@playwright/test";
import { ownServer } from "./own-server";

// D116 on the page, real routes, a server of its own: the first owner makes a one-person link that lets the member DM Alvin
// (the warning line shows once Alvin is ticked); the member joins with a password and finds Alvin under Agents, with the
// note that the owner can read the chat; the owner sees the chat under Member chats, named by member, and sets the member's
// turns a day on Edit access. At 1280 and 390.
const noOverflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

for (const w of [1280, 390]) {
  const srv = ownServer(`qa-d116-member-dms-${w}`);
  test.describe(`member DMs at ${w}`, () => {
    test.beforeAll(async () => { await srv.setup(); });
    test.afterAll(async () => { await srv.teardown(); });

    test(`grant, join, both sidebars and the cap at ${w}`, async ({ page, browser }) => {
      const size = { width: w, height: w === 390 ? 844 : 800 };
      expect((await srv.control("POST", "/api/test/seed-agent", { name: "Alvin", providerId: "claude", model: "sonnet" })).status).toBe(201);
      const { request, cookies } = await srv.owner();
      await page.context().addCookies(cookies);
      await page.setViewportSize(size);

      await page.goto(`${srv.base()}/people`);
      const links = page.getByTestId("invite-links");
      await links.getByTestId("link-new").click();
      await links.getByTestId("access-role-member").click();
      await expect(links.getByTestId("access-agent-note")).toHaveCount(0);
      await links.getByTestId("access-agent").first().check();
      await expect(links.getByTestId("access-agent-note")).toBeVisible();
      expect(await noOverflow(page)).toBe(0);
      await links.screenshot({ path: test.info().outputPath(`member-link-form-${w}.png`) });
      await links.getByTestId("link-create").click();
      const path = new URL(await links.getByTestId("link-url").inputValue()).pathname;
      await links.getByTestId("link-done").click();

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

      // ...and sets their turns a day on Edit access.
      await page.goto(`${srv.base()}/people`);
      const row = page.getByTestId("person-row").filter({ hasText: email });
      await row.getByTestId("person-edit-access").click();
      const cap = row.getByTestId("edit-access-dm-cap");
      await expect(cap).toHaveAttribute("placeholder", "50");
      await cap.fill("0");
      await expect(row.getByTestId("edit-access-save")).toBeDisabled();
      await cap.fill("20");
      expect(await noOverflow(page)).toBe(0);
      await row.screenshot({ path: test.info().outputPath(`member-cap-${w}.png`) });
      await row.getByTestId("edit-access-save").click();
      await expect(row.getByTestId("person-saved")).toBeVisible();
      expect(JSON.stringify(await (await request.get("/api/audit?kind=member_dm.")).json())).toMatch(/member_dm\.cap_set[^}]*: 20/);
      // The People rows carry the cap, so Edit access starts from it.
      await page.reload();
      await page.getByTestId("person-row").filter({ hasText: email }).getByTestId("person-edit-access").click();
      await expect(page.getByTestId("person-row").filter({ hasText: email }).getByTestId("edit-access-dm-cap")).toHaveValue("20");
    });
  });
}
