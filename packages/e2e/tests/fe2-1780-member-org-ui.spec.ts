import { expect, test } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

// #1780 / #279 on the page, real routes, a server of its own [automapal-orcie-fe-2]: a member (not the owner) opens /org and sees
// exactly the agents GET /api/org gives them, nested by manager: Dev reports to them, QA reports to Dev, and Solo (which they can
// DM but don't manage) is not on the chart. In the member's DM with Dev the browser button follows what the server answers that
// member on GET /api/agents/:id/browser (and the session's browser flag): a 200 shows it; a 404 (no access) or 409 (no browser,
// as on this container-less server) does not. Fails on main, where a member has no org page.
const srv = ownServer("fe2-1780-member-org");
test.describe("member org chart and browser button", () => {
  test.beforeAll(async () => { await srv.setup(); });
  test.afterAll(async () => { await srv.teardown(); });

  test("a member's /org shows only GET /api/org, nested; the browser button follows the server", async ({ page, browser }) => {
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
    const solo = await make("Solo");

    // A one-person member link that lets them DM Dev and Solo.
    await page.context().addCookies(cookies);
    await page.goto(`${srv.base()}/people`);
    const links = page.getByTestId("invite-links");
    await links.getByTestId("link-new").click();
    await links.getByTestId("access-role-member").click();
    for (const name of ["Dev", "Solo"]) await links.locator("label", { hasText: new RegExp(`^\\s*${name}\\s*$`) }).getByTestId("access-agent").check();
    await links.getByTestId("link-create").click();
    const path = new URL(await links.getByTestId("link-url").inputValue()).pathname;
    await links.getByTestId("link-done").click();
    const ctx = await browser.newContext();
    const m = await ctx.newPage();
    await m.goto(`${srv.base()}${path}`);
    await m.getByTestId("join-password-email").fill("pat@example.test");
    await m.getByTestId("join-password-password").fill("member long password");
    await m.getByTestId("join-password-submit").click();
    await expect(m.getByTestId("conversation-list")).toBeVisible();

    // The owner makes the member Dev's manager (the confirm repeats the save with the listed agents; QA comes along under Dev).
    const people = ((await (await request.get("/api/people")).json()) as { people: { id: string; role: string; state: string }[] }).people;
    const patId = people.find((p) => p.role === "member" && p.state === "approved")!.id;
    const ask = await request.patch(`/api/agents/${dev}`, { data: { org: { managerPerson: patId } }, headers });
    expect(ask.status()).toBe(409);
    const list = ((await ask.json()) as { agents: { id: string }[] }).agents.map((a) => a.id);
    expect((await request.patch(`/api/agents/${dev}`, { data: { org: { managerPerson: patId }, confirmAgents: list }, headers })).status()).toBe(200);

    // What the server gives the member: their session (not the owner) and their org.
    const session = (await (await m.request.get(`${srv.base()}/api/session`)).json()) as { role: string; features?: { browser?: boolean } };
    expect(session.role).toBe("member");
    const org = await m.request.get(`${srv.base()}/api/org`);
    expect(org.status()).toBe(200);
    const managed = ((await org.json()) as { agents: { id: string; manager: string }[] }).agents;
    expect(managed.map((a) => a.id).sort()).toEqual([dev, qa].sort());
    expect(managed.find((a) => a.id === qa)!.manager).toBe(dev);

    // /org: the sidebar row, the member's wording, exactly the server's agents, QA under Dev, Solo nowhere.
    await m.goto(`${srv.base()}/`);
    await m.getByTestId("open-org").click();
    const chart = m.getByTestId("org-chart");
    await expect(chart).toBeVisible();
    await expect(chart.getByTestId("org-sub")).toHaveText("The agents that report to you, and who reports to whom among them. Click an agent to open your chat with it.");
    await expect(chart.getByTestId("org-node")).toHaveCount(managed.length);
    expect((await chart.getByTestId("org-node").evaluateAll((els) => els.map((e) => e.getAttribute("data-id")))).sort()).toEqual(managed.map((a) => a.id).sort());
    await expect(chart.locator(`[data-testid="org-node"][data-id="${solo}"]`)).toHaveCount(0);
    const devItem = chart.locator("li").filter({ has: m.locator(`> .onode-card [data-testid="org-node"][data-id="${dev}"]`) });
    await expect(devItem.locator(`> ul [data-testid="org-node"][data-id="${qa}"]`)).toHaveCount(1);
    await expect(chart.getByTestId("org-edit")).toHaveCount(0); // read-only for a member
    await m.screenshot({ path: test.info().outputPath("fe2-1780-member-org.png") });

    // Dev's card opens the member's DM with Dev; the browser button is there exactly when the server lets this member see it.
    await chart.locator(`[data-testid="org-node"][data-id="${dev}"]`).click();
    await expect(m.getByTestId("member-dm-note")).toBeVisible();
    const view = await m.request.get(`${srv.base()}/api/agents/${dev}/browser`);
    const allowed = session.features?.browser === true && view.status() === 200;
    if (!allowed) expect([404, 409], `member GET browser: ${view.status()}`).toContain(view.status());
    await expect(m.locator(`[data-testid="browser-open"][data-id="${dev}"]`)).toHaveCount(allowed ? 1 : 0);
    // Solo isn't theirs: never a button, whatever the browser flag.
    await m.goto(`${srv.base()}/`);
    await m.getByTestId("section-member-direct").getByTestId("conversation-item").filter({ hasText: "Solo" }).click();
    await expect(m.getByTestId("member-dm-note")).toBeVisible();
    await expect(m.getByTestId("browser-open")).toHaveCount(0);
    await ctx.close();
  });
});
