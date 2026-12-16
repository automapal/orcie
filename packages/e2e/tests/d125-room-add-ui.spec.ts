import { expect, test, type Browser, type Page } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

// D125 slice 2 on the page (Author: automapal-frontend-dev), real routes, a server of its own. Pat joins with read-and-send on
// #General and is made Dev's manager (QA reports to Dev). In #General's member list Pat adds Dev. Then Kim joins #General with no
// agent grant, and Pat's add of QA is refused, naming Kim. At 1280 and 390.
const noOverflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

for (const w of [1280, 390]) {
  const srv = ownServer(`fe-d125-room-add-${w}`);
  test.describe(`a manager adds agents to a room at ${w}`, () => {
    test.beforeAll(async () => { await srv.setup(); });
    test.afterAll(async () => { await srv.teardown(); });

    test(`add, then a refusal naming who can't message it, at ${w}`, async ({ page, browser }) => {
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
      const general = ((await (await request.get("/api/conversations")).json()) as { conversations: { id: string; kind: string; title: string }[] })
        .conversations.find((c) => c.kind === "room")!;

      // A member joins through a one-person link with read-and-send on the room.
      const join = async (b: Browser, email: string) => {
        await page.goto(`${srv.base()}/people`);
        const links = page.getByTestId("invite-links");
        await links.getByTestId("link-new").click();
        await links.getByTestId("access-role-member").click();
        await links.getByTestId("access-room").first().check();
        await links.getByTestId("link-create").click();
        const path = new URL(await links.getByTestId("link-url").inputValue()).pathname;
        await links.getByTestId("link-done").click();
        const ctx = await b.newContext({ viewport: size });
        const m = await ctx.newPage();
        await m.goto(`${srv.base()}${path}`);
        await m.getByTestId("join-password-email").fill(email);
        await m.getByTestId("join-password-password").fill("member long password");
        await m.getByTestId("join-password-submit").click();
        await expect(m.getByTestId("conversation-list")).toBeVisible();
        return { ctx, m };
      };
      const pat = await join(browser, `pat${w}@example.test`);

      // The owner makes Pat Dev's manager (the confirm repeats the save with the listed agents).
      const people = ((await (await request.get("/api/people")).json()) as { people: { id: string; role: string; state: string }[] }).people;
      const patId = people.find((p) => p.role === "member" && p.state === "approved")!.id;
      const ask = await request.patch(`/api/agents/${dev}`, { data: { org: { managerPerson: patId } }, headers });
      expect(ask.status()).toBe(409);
      const list = ((await ask.json()) as { agents: { id: string }[] }).agents.map((a) => a.id);
      expect((await request.patch(`/api/agents/${dev}`, { data: { org: { managerPerson: patId }, confirmAgents: list }, headers })).status()).toBe(200);

      // Pat opens #General's member list and adds Dev.
      const m = pat.m;
      await m.goto(`${srv.base()}/c/${general.id}`);
      await m.getByTestId("member-stack").click();
      const add = m.getByTestId("manager-add");
      await expect(add.getByTestId("manager-add-agent")).toHaveCount(2);
      expect(await noOverflow(m)).toBe(0);
      await m.screenshot({ path: test.info().outputPath(`d125-room-add-${w}.png`) });
      if (w < 700) expect((await add.getByTestId("manager-add-agent").first().boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await add.locator(`[data-testid="manager-add-agent"][data-agent="${dev}"]`).click();
      await expect(m.getByTestId("roster-agent").filter({ hasText: "Dev" })).toHaveCount(1);
      await expect(add.getByTestId("manager-add-agent")).toHaveCount(1); // only QA is left to add

      // Kim joins #General with no agent grant: Pat's add of QA is refused, naming Kim.
      const kim = await join(browser, `kim${w}@example.test`);
      await m.reload();
      await m.getByTestId("member-stack").click();
      await m.locator(`[data-testid="manager-add-agent"][data-agent="${qa}"]`).click();
      await expect(m.getByTestId("manager-add-error")).toContainText("can't message QA yet, so only the owner can add it here.");
      await expect(m.getByTestId("manager-add-error")).toContainText("kim");
      expect(await noOverflow(m)).toBe(0);
      await m.screenshot({ path: test.info().outputPath(`d125-room-add-refused-${w}.png`) });
      await kim.ctx.close();
      await pat.ctx.close();
    });
  });
}
