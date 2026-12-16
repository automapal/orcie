import { expect, test, type Page } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

// D125 slice 3 on the page (Author: automapal-frontend-dev), real routes, a server of its own. Pat joins and is made Dev's manager,
// then writes Dev's role and standing instructions through PATCH /api/org/agents/:id. The owner's profile of Dev names Pat and the
// fields; "Keep as mine" saves them unchanged and the server no longer marks them as Pat's. At 1280 and 390.
const noOverflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

for (const w of [1280, 390]) {
  const srv = ownServer(`fe-d125-keep-mine-${w}`);
  test.describe(`the owner keeps a manager's profile text at ${w}`, () => {
    test.beforeAll(async () => { await srv.setup(); });
    test.afterAll(async () => { await srv.teardown(); });

    test(`profile-by names the manager; Keep as mine clears it, at ${w}`, async ({ page, browser }) => {
      const size = { width: w, height: w === 390 ? 844 : 800 };
      const { request, csrf, cookies } = await srv.owner();
      const headers = { [CSRF]: csrf };
      const r = await request.post("/api/agents", { data: { name: "Dev", providerId: "fake" }, headers });
      expect(r.status()).toBe(201);
      const dev = (await r.json()) as { id: string; dmId: string };
      await page.context().addCookies(cookies);
      await page.setViewportSize(size);

      // Pat joins as a member through a one-person link.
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

      // The owner makes Pat Dev's manager (the confirm repeats the save with the listed agents).
      const people = ((await (await request.get("/api/people")).json()) as { people: { id: string; role: string; state: string }[] }).people;
      const patId = people.find((p) => p.role === "member" && p.state === "approved")!.id;
      const ask = await request.patch(`/api/agents/${dev.id}`, { data: { org: { managerPerson: patId } }, headers });
      expect(ask.status()).toBe(409);
      const list = ((await ask.json()) as { agents: { id: string }[] }).agents.map((a) => a.id);
      expect((await request.patch(`/api/agents/${dev.id}`, { data: { org: { managerPerson: patId }, confirmAgents: list }, headers })).status()).toBe(200);

      // Pat writes Dev's role and standing instructions.
      const wrote = await m.evaluate(async ({ id, csrfHeader }) => {
        const s = (await (await fetch("/api/session")).json()) as { csrfToken: string };
        const x = await fetch(`/api/org/agents/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json", [csrfHeader]: s.csrfToken }, body: JSON.stringify({ role: "Release notes", instructions: "Ask Pat before posting." }) });
        return x.status;
      }, { id: dev.id, csrfHeader: CSRF });
      expect(wrote).toBe(200);
      const by = async () => ((await (await request.get("/api/agents")).json()) as { agents: { id: string; profileBy?: Record<string, string> }[] }).agents.find((a) => a.id === dev.id)!.profileBy;
      expect(await by()).toEqual({ role: patId, instructions: patId });

      // The owner opens Dev's profile: the note names the fields and offers Keep as mine.
      await page.goto(`${srv.base()}/c/${dev.dmId}`);
      await page.getByTestId("edit-profile").click();
      const note = page.getByTestId("profile-by");
      await expect(note).toContainText(`pat${w} wrote these fields: role, standing instructions.`);
      await expect(note).toContainText("Dev treats them as a member's words");
      await expect(page.getByTestId("profile-role")).toHaveValue("Release notes");
      expect(await noOverflow(page)).toBe(0);
      if (w < 700) expect((await page.getByTestId("profile-keep-mine").boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await page.screenshot({ path: test.info().outputPath(`d125-keep-mine-${w}.png`) });

      await page.getByTestId("profile-keep-mine").click();
      await expect.poll(by).toBeUndefined();
      await page.goto(`${srv.base()}/c/${dev.dmId}`);
      await page.getByTestId("edit-profile").click();
      await expect(page.getByTestId("profile-role")).toHaveValue("Release notes");
      await expect(page.getByTestId("profile-by")).toHaveCount(0);
      await ctx.close();
    });
  });
}
