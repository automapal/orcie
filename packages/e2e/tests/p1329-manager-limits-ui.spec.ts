// #1329 [automapal-orcie-fe-2]: D125 limits on the page, a server of its own. Pat joins with a DM to Dev and the owner makes Pat
// Dev's manager. In the DM, Pat opens Dev's profile: daily limits, usage and autonomy, lower only. A lower limit and a lower
// autonomy are the server's; a raise typed in is explained and not sent; and after the owner lowers a limit under Pat's page,
// Pat's now-higher value meets the server's real 403 only_lower, said in the page's words, and the page reads the saved values
// again. The last refusal (403 cannot_send) is answered here and turns it read-only. No pause or resume. 1280 en, 390 zh-CN.
import { expect, test, type Route } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

const srv = ownServer("p1329-manager-limits", { ORCIE_DAILY_LIMITS: "1" }); // limits on (#421 keeps them off by default)
const overflow = (p: import("@playwright/test").Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test.describe("#1329 a manager lowers a managed agent's limits", () => {
  test.describe.configure({ mode: "serial" });
  let path = "", agentId = "";
  test.beforeAll(async ({ browser }) => {
    await srv.setup();
    const { request, cookies, csrf } = await srv.owner();
    const r = await request.post("/api/agents", { data: { name: "Dev", providerId: "fake" }, headers: { [CSRF]: csrf } });
    expect(r.status()).toBe(201);
    agentId = ((await r.json()) as { id: string }).id;
    const ctx = await browser.newContext();
    await ctx.addCookies(cookies);
    const page = await ctx.newPage();
    await page.goto(`${srv.base()}/people`);
    const links = page.getByTestId("invite-links");
    await links.getByTestId("link-new").click();
    await links.getByTestId("access-role-member").click();
    await links.getByTestId("access-agent").first().check();
    await links.getByTestId("link-create").click();
    path = new URL(await links.getByTestId("link-url").inputValue()).pathname;
    await ctx.close();
  });
  test.afterAll(async () => { await srv.teardown(); });

  for (const [width, height, locale] of [[1280, 800, "en"], [390, 844, "zh-CN"]] as const) {
    test(`${width} ${locale}: lower only, a server only_lower is said, cannot_send turns it read-only`, async ({ browser }) => {
      const { request, csrf } = await srv.owner();
      const headers = { [CSRF]: csrf };
      // The owner's starting values, each run.
      expect((await request.put(`/api/agents/${agentId}/autonomy`, { data: { level: "autonomous" }, headers })).status()).toBe(200);
      expect((await request.put(`/api/agents/${agentId}/limits`, { data: { dailyTokens: 200000, dailyActions: 100 }, headers })).status()).toBe(200);

      const ctx = await browser.newContext({ viewport: { width, height } });
      await ctx.addInitScript((l) => localStorage.setItem("orcie.locale", l), locale);
      const m = await ctx.newPage();
      if (locale === "en") {
        await m.goto(`${srv.base()}${path}`);
        await m.getByTestId("join-password-email").fill("pat1329@example.test");
        await m.getByTestId("join-password-password").fill("member long password");
        await m.getByTestId("join-password-submit").click();
        await expect(m.getByTestId("conversation-list")).toBeVisible();
        const people = ((await (await request.get("/api/people")).json()) as { people: { id: string; role: string; state: string }[] }).people;
        const pat = people.find((p) => p.role === "member" && p.state === "approved")!.id;
        const body = { org: { managerPerson: pat } };
        const ask = await request.patch(`/api/agents/${agentId}`, { data: body, headers });
        if (ask.status() === 409) {
          const list = ((await ask.json()) as { agents: { id: string }[] }).agents.map((a) => a.id);
          expect((await request.patch(`/api/agents/${agentId}`, { data: { ...body, confirmAgents: list }, headers })).status()).toBe(200);
        } else expect(ask.status()).toBe(200);
        (globalThis as { patCookies1329?: unknown }).patCookies1329 = await ctx.cookies();
      } else await ctx.addCookies((globalThis as { patCookies1329?: Parameters<typeof ctx.addCookies>[0] }).patCookies1329!);

      await m.goto(`${srv.base()}/`);
      await m.getByTestId("section-member-direct").getByTestId("conversation-item").filter({ hasText: "Dev" }).click();
      await m.getByTestId("managed-profile").click();
      const panel = m.getByTestId("managed-agent-profile").getByTestId("managed-limits");
      const actions = panel.getByTestId("managed-limits-actions"), save = panel.getByTestId("managed-limits-save");
      await expect(actions).toHaveValue("100");
      await expect(panel.getByTestId("limits-pause")).toHaveCount(0);
      // Autonomy: this level and the lower ones (all three, it is at the top).
      await expect(panel.getByTestId("managed-autonomy-level").locator("option")).toHaveCount(3);

      // A raise is explained and not sent.
      await actions.fill("150");
      await expect(panel.getByTestId("managed-limits-why")).toBeVisible();
      await expect(save).toBeDisabled();
      // A lower value is the server's.
      await actions.fill("60");
      await expect(panel.getByTestId("managed-limits-why")).toHaveCount(0);
      await save.click();
      await expect(panel.getByTestId("managed-limits-note")).toBeFocused();
      const now = async () => (await (await request.get(`/api/agents/${agentId}/limits`)).json()) as { dailyActions: number; autonomy: string };
      expect((await now()).dailyActions).toBe(60);
      expect(await overflow(m)).toBeLessThanOrEqual(0);
      await m.screenshot({ path: test.info().outputPath(`manager-limits-${width}-${locale}.png`), fullPage: true });

      // The owner lowers it under Pat's page; Pat's 50 is now a raise, and the server says so (403 only_lower).
      expect((await request.put(`/api/agents/${agentId}/limits`, { data: { dailyActions: 30 }, headers })).status()).toBe(200);
      await actions.fill("50");
      await save.click();
      await expect(panel.getByTestId("managed-limits-error")).toBeFocused();
      await expect(actions).toHaveValue("30"); // read again: the box shows what is saved now, as the message says
      await expect(panel.getByTestId("managed-limits-why")).toHaveCount(0);
      expect((await now()).dailyActions).toBe(30);
      await m.screenshot({ path: test.info().outputPath(`manager-only-lower-${width}-${locale}.png`), fullPage: true });

      // Lower autonomy, the server's.
      await panel.getByTestId("managed-autonomy-level").selectOption("supervised");
      await panel.getByTestId("managed-autonomy-save").click();
      await expect(panel.getByTestId("managed-limits-note")).toBeFocused();
      expect((await now()).autonomy).toBe("supervised");
      await expect(panel.getByTestId("managed-autonomy-level").locator("option")).toHaveCount(2);

      // 403 cannot_send (answered here) turns it read-only.
      await m.route(new RegExp(`/api/agents/${agentId}/autonomy$`), (route: Route) =>
        route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ code: "cannot_send" }) }));
      await panel.getByTestId("managed-autonomy-level").selectOption("off");
      await panel.getByTestId("managed-autonomy-save").click();
      await expect(panel.getByTestId("managed-limits-readonly")).toBeFocused();
      await expect(panel.getByTestId("managed-limits-save")).toHaveCount(0);
      await expect(panel.getByTestId("managed-autonomy-save")).toHaveCount(0);
      expect(await overflow(m)).toBeLessThanOrEqual(0);
      await m.screenshot({ path: test.info().outputPath(`manager-limits-readonly-${width}-${locale}.png`), fullPage: true });
      await ctx.close();
    });
  }
});
