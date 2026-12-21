import { expect, test, type Page } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

// D119 on the page, at 1280 and 390, a server of its own. The menu switch on a real server (the flag, the line, ticked after);
// the confirm that lists the shared rooms before the agent leaves them (the 409 mocked: two real Orcies are the server tests'
// job); off re-adds nothing; a shared room's + Add and a mirror's Add my agent leave the agent out with a line; sharing a room it
// is in is refused in words naming it.
const noOverflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
type Conv = { id: string; kind: string; title: string; memberIds?: string[] };

for (const w of [1280, 390]) {
  const srv = ownServer(`qa-d119-${w}`);
  test.describe(`Don't add to shared rooms at ${w}`, () => {
    test.describe.configure({ mode: "serial" });
    test.beforeAll(async () => { await srv.setup(); });
    test.afterAll(async () => { await srv.teardown(); });
    const tap = w === 390 ? 44 : 24;

    test(`the menu switch and the confirm at ${w}`, async ({ page }) => {
      for (const name of ["Alvin", "Bea"]) expect((await srv.control("POST", "/api/test/seed-agent", { name, providerId: "claude", model: "sonnet" })).status).toBe(201);
      const { request, cookies } = await srv.owner();
      const agents = ((await (await request.get("/api/agents")).json()) as { agents: { id: string; name: string; dmId: string; sharedRooms?: boolean }[] }).agents;
      const alvin = agents.find((a) => a.name === "Alvin")!, bea = agents.find((a) => a.name === "Bea")!;
      await page.context().addCookies(cookies);
      await page.setViewportSize({ width: w, height: w === 390 ? 844 : 800 });

      // On, no shared rooms: the real PATCH, the line, and ticked when the menu opens again.
      await page.goto(`${srv.base()}/c/${alvin.dmId}`);
      await page.getByTestId("agent-menu").click();
      const item = page.getByTestId("menu-no-shared-rooms");
      await expect(item).toHaveText("Don't add to shared rooms");
      expect((await item.boundingBox())!.height).toBeGreaterThanOrEqual(tap);
      await item.click();
      await expect(page.getByTestId("agent-menu-note")).toHaveText("Alvin won't be added to shared rooms.");
      await page.getByTestId("agent-menu").click();
      await expect(page.getByTestId("menu-no-shared-rooms")).toHaveAttribute("aria-checked", "true");
      await expect(page.getByTestId("menu-no-shared-rooms")).toHaveText("✓ Don't add to shared rooms");
      expect((await (await request.get("/api/agents")).json()).agents.find((a: { id: string }) => a.id === alvin.id).sharedRooms).toBe(false);
      // Off again: says it re-adds nothing.
      await page.getByTestId("menu-no-shared-rooms").click();
      await expect(page.getByTestId("agent-menu-note")).toHaveText("Alvin can be added to shared rooms again. It wasn't put back in any room.");

      // In shared rooms: the server's 409 lists them; Cancel changes nothing; confirm sends confirmLeave and says how many.
      const bodies: unknown[] = [];
      await page.route(`**/api/agents/${bea.id}`, async (r) => {
        if (r.request().method() !== "PATCH") return r.fallback();
        const b = r.request().postDataJSON() as { confirmLeave?: boolean };
        bodies.push(b);
        if (!b.confirmLeave) return r.fulfill({ status: 409, json: { error: "x", code: "agent_in_shared_rooms", rooms: [{ id: "r_design", title: "Design review with Beta" }, { id: "r_ops", title: "Ops" }] } });
        return r.fallback();
      });
      await page.goto(`${srv.base()}/c/${bea.dmId}`);
      await page.getByTestId("agent-menu").click();
      await page.getByTestId("menu-no-shared-rooms").click();
      const dlg = page.getByTestId("shared-leave-dialog");
      await expect(dlg.getByRole("heading")).toHaveText("Take Bea out of shared rooms?");
      await expect(dlg.getByTestId("shared-leave-room")).toHaveText(["#Design review with Beta", "#Ops"]);
      for (const id of ["shared-leave-cancel", "shared-leave-confirm"]) expect((await dlg.getByTestId(id).boundingBox())!.height).toBeGreaterThanOrEqual(tap);
      expect(await noOverflow(page)).toBe(0);
      await dlg.screenshot({ path: test.info().outputPath(`shared-leave-${w}.png`) });
      await dlg.getByTestId("shared-leave-cancel").click();
      await expect(dlg).toHaveCount(0);
      await page.getByTestId("agent-menu").click();
      await page.getByTestId("menu-no-shared-rooms").click();
      await dlg.getByTestId("shared-leave-confirm").click();
      await expect(page.getByTestId("agent-menu-note")).toHaveText("Bea left 2 shared rooms and won't be added to shared rooms.");
      expect(bodies).toEqual([{ sharedRooms: false }, { sharedRooms: false }, { sharedRooms: false, confirmLeave: true }]);
      expect((await (await request.get("/api/agents")).json()).agents.find((a: { id: string }) => a.id === bea.id).sharedRooms).toBe(false);
    });

    test(`pickers and refusals at ${w}`, async ({ page }) => {
      const { request, csrf, cookies } = await srv.owner();
      const agents = ((await (await request.get("/api/agents")).json()) as { agents: { id: string; name: string; sharedRooms?: boolean }[] }).agents;
      const alvin = agents.find((a) => a.name === "Alvin")!, bea = agents.find((a) => a.name === "Bea")!;
      expect(bea.sharedRooms).toBe(false);
      const mk = async (title: string, ids: string[]) => (await (await request.post("/api/rooms", { data: { title, agentIds: ids }, headers: { [CSRF]: csrf } })).json()) as Conv;
      const shared = await mk(`Shared ${w}`, [alvin.id]), mirror = await mk(`Mirror ${w}`, []), withBea = await mk(`With Bea ${w}`, [bea.id]);
      // The C4 fields come from a pairing; here the list answer gains them (the server side has its own tests).
      await page.route("**/api/conversations", async (r) => {
        if (r.request().method() !== "GET") return r.fallback();
        const res = await r.fetch();
        const body = await res.json() as { conversations: Conv[] };
        await r.fulfill({ response: res, json: { ...body, conversations: body.conversations.map((c) =>
          c.id === shared.id ? { ...c, sharedWith: [{ peerId: "peer_beta", org: "Beta" }] }
          : c.id === mirror.id ? { ...c, mirror: { hostOrg: "Beta", hostActivity: [], state: "active", agents: [] } } : c) } });
      });
      await page.route("**/api/peers", (r) => r.request().method() === "GET" ? r.fulfill({ json: { peers: [{ id: "peer_gamma", name: "Gamma", state: "active", connected: true, fingerprint: "0a1b 2c3d 4e5f 6a7b 8c9d 0e1f" }] } }) : r.fallback());
      await page.route(`**/api/conversations/${withBea.id}/peers`, (r) => r.fulfill({ status: 409, json: { error: "x", code: "agent_not_shareable", agent: "Bea" } }));
      await page.context().addCookies(cookies);
      await page.setViewportSize({ width: w, height: w === 390 ? 844 : 800 });

      // A shared room of ours: + Add leaves Bea out, with the line.
      await page.goto(`${srv.base()}/c/${shared.id}`);
      await page.getByTestId("room-agents").click();
      const menu = page.getByTestId("room-agents-menu");
      await expect(menu.getByText("Alvin", { exact: true })).toBeVisible();
      await expect(menu.getByText("Bea", { exact: true })).toHaveCount(0);
      await expect(menu.getByTestId("room-agents-hidden")).toHaveText(`1 agent is set to "Don't add to shared rooms" and not listed.`);
      expect(await noOverflow(page)).toBe(0);
      await page.screenshot({ path: test.info().outputPath(`shared-room-picker-${w}.png`) });

      // A room shared with us: Add my agent leaves Bea out too.
      await page.goto(`${srv.base()}/c/${mirror.id}`);
      await page.getByTestId("mirror-menu").click();
      await page.getByTestId("mirror-menu-agents").click();
      await page.getByTestId("mirror-add").click();
      const picker = page.getByTestId("mirror-picker");
      await expect(picker.getByText("Alvin", { exact: true })).toBeVisible();
      await expect(picker.getByText("Bea", { exact: true })).toHaveCount(0);
      await expect(page.getByTestId("mirror-picker-hidden")).toHaveText(`1 agent is set to "Don't add to shared rooms" and not listed.`);
      expect(await noOverflow(page)).toBe(0);
      await page.screenshot({ path: test.info().outputPath(`mirror-picker-${w}.png`) });

      // A room that isn't shared lists Bea as usual; sharing it while Bea is in it is refused in words naming her.
      await page.goto(`${srv.base()}/c/${withBea.id}`);
      await page.getByTestId("room-agents").click();
      await expect(page.getByTestId("room-agents-menu").getByText("Bea", { exact: true })).toBeVisible();
      await expect(page.getByTestId("room-agents-hidden")).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("room-agents-menu")).toHaveCount(0);
      await page.getByTestId("room-share").click();
      await page.getByTestId("share-with").first().click();
      await expect(page.getByTestId("room-share-error")).toHaveText(`Bea is in this room and set to "Don't add to shared rooms". Take it out of the room, or switch that off in its menu, first.`);
      expect(await noOverflow(page)).toBe(0);
      await page.screenshot({ path: test.info().outputPath(`share-refused-${w}.png`) });
    });
  });
}
