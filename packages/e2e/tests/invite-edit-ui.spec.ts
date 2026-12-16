import { expect, test, type Page } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

// GAPS 149 on the page (Author: automapal-frontend-dev), real routes, a server of its own: the owner edits an open email invite.
// Edit… opens the picker at the invite's current choices (read only, #General); the owner makes it read and send in #Launch only,
// saves, and GET /api/invites returns the new grants; after a reload the picker starts from them. An invite for a member who may
// not post offers no Edit… (the picker can't show it). At 1280 and 390.
const noOverflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
type Grants = { role: string; canSend: boolean; rooms: string[] };

for (const w of [1280, 390]) {
  const srv = ownServer(`fe-invite-edit-${w}`);
  test.describe(`the owner edits an open invite at ${w}`, () => {
    test.beforeAll(async () => { await srv.setup(); });
    test.afterAll(async () => { await srv.teardown(); });

    test(`Edit… starts from the invite's choices and saves new ones, at ${w}`, async ({ page }) => {
      const { request, csrf, cookies } = await srv.owner();
      const headers = { [CSRF]: csrf };
      const convs = ((await (await request.get("/api/conversations")).json()) as { conversations: { id: string; kind: string; title: string }[] }).conversations;
      const general = convs.find((c) => c.kind === "room")!;
      const agent = ((await (await request.get("/api/agents")).json()) as { agents: { id: string; role?: string }[] }).agents.find((a) => a.role !== "hr")!;
      const launch = await request.post("/api/rooms", { data: { title: "Launch", agentIds: [agent.id] }, headers });
      expect(launch.status()).toBe(201);
      const launchId = ((await launch.json()) as { id: string }).id;
      const invite = async (email: string, data: object) => {
        const r = await request.post("/api/invites", { data: { email, ...data }, headers });
        expect(r.status(), email).toBe(201);
      };
      await invite(`sam${w}@example.test`, { role: "viewer", rooms: [general.id] });
      // A member who may not post can't be shown in the picker (read only or read and send), so that invite offers no Edit…:
      // saving it would widen it (QA on e2f4989a).
      await invite(`kit${w}@example.test`, { role: "member", canSend: false, rooms: [general.id] });
      const grants = async () => ((await (await request.get("/api/invites")).json()) as { invites: { email: string; grants?: Grants }[] }).invites.find((i) => i.email.startsWith("sam"))!.grants;
      expect(await grants()).toMatchObject({ role: "viewer", rooms: [general.id] });

      await page.context().addCookies(cookies);
      await page.setViewportSize({ width: w, height: w === 390 ? 844 : 800 });
      await page.goto(`${srv.base()}/people`);
      await expect(page.getByTestId("invite-row")).toHaveCount(2);
      await expect(page.getByTestId("invite-row").filter({ hasText: `kit${w}@` }).getByTestId("invite-edit")).toHaveCount(0);
      await expect(page.getByTestId("invite-row").filter({ hasText: `kit${w}@` }).getByTestId("invite-edit-why")).toHaveText("Revoke and invite again to change it.");
      await expect(page.getByTestId("invite-row").filter({ hasText: `sam${w}@` }).getByTestId("invite-edit-why")).toHaveCount(0);
      if (w >= 700) { // Revoke… and its hint end at the row's right edge, like the other rows' buttons
        const kit = page.getByTestId("invite-row").filter({ hasText: `kit${w}@` });
        const edge = (await kit.boundingBox())!, rv = (await kit.getByTestId("invite-revoke").boundingBox())!;
        // The hint's box always fills the line, so measure where its text ends (QA on 513c269e).
        const whyText = await kit.getByTestId("invite-edit-why").evaluate((el) => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect().right; });
        const right = edge.x + edge.width - 12; // the row's padding
        expect(Math.abs(rv.x + rv.width - right)).toBeLessThan(3);
        expect(Math.abs(whyText - right)).toBeLessThan(3);
        await kit.screenshot({ path: test.info().outputPath(`invite-edit-why-${w}.png`) });
      }
      const row = page.getByTestId("invite-row").filter({ hasText: `sam${w}@` });
      await row.getByTestId("invite-edit").click();
      const form = row.getByTestId("invite-edit-form");
      await expect(form.getByTestId("access-role-viewer")).toBeChecked();
      const box = (title: string) => form.locator("label", { hasText: title }).getByTestId("access-room");
      await expect(box("General")).toBeChecked();
      await expect(box("Launch")).not.toBeChecked();

      await form.getByTestId("access-role-member").check();
      await box("General").uncheck();
      await box("Launch").check();
      // The email and expiry stay at the top of the open row, and the picker sits below them at the row's full width.
      const who = (await row.getByTestId("invite-email-text").boundingBox())!, pick = (await form.boundingBox())!, line = (await row.boundingBox())!;
      expect(who.y + who.height).toBeLessThanOrEqual(pick.y);
      expect(who.y - line.y).toBeLessThan(24);
      expect(Math.abs(pick.x - who.x)).toBeLessThan(4);
      expect(pick.width).toBeGreaterThan(line.width - 40);
      expect(await noOverflow(page)).toBe(0);
      if (w < 700) expect((await form.getByTestId("invite-edit-save").boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await page.getByTestId("invites").scrollIntoViewIfNeeded();
      await page.screenshot({ path: test.info().outputPath(`invite-edit-${w}.png`) });
      await form.getByTestId("invite-edit-save").click();
      await expect(row.getByTestId("invite-edit-form")).toHaveCount(0);
      await expect.poll(grants).toMatchObject({ role: "member", rooms: [launchId] });

      // A reload starts the picker from the saved choices.
      await page.reload();
      const row2 = page.getByTestId("invite-row").filter({ hasText: `sam${w}@` });
      await row2.getByTestId("invite-edit").click();
      const again = row2.getByTestId("invite-edit-form");
      await expect(again.getByTestId("access-role-member")).toBeChecked();
      await expect(again.locator("label", { hasText: "Launch" }).getByTestId("access-room")).toBeChecked();
      await expect(again.locator("label", { hasText: "General" }).getByTestId("access-room")).not.toBeChecked();
      // Cancel after changing the choices saves nothing (QA: a Cancel wired to save must fail this).
      await again.getByTestId("access-role-viewer").check();
      await again.locator("label", { hasText: "General" }).getByTestId("access-room").check();
      await again.getByTestId("invite-edit-cancel").click();
      await expect(page.getByTestId("invite-edit-form")).toHaveCount(0);
      await page.waitForLoadState("networkidle");
      expect(await grants()).toMatchObject({ role: "member", rooms: [launchId] });
    });
  });
}
