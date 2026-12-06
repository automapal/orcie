import { expect, test, type Page } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

// B4 on the page (GAPS "Browser help request"): an agent asks the owner to take over its browser. Wherever the owner is, a notice
// names the agent and its reason (plain text), the agent's chat in the sidebar says "Needs you", and one button opens that
// agent's browser view, where Take control is. The browser sidecar needs Docker, so its routes are answered by the page's own
// network layer, as in browser-pip-ui: this spec is about the screen.
const srv = ownServer("qa-browser-help");
const T0 = "2026-12-05T10:00:00.000Z";
const REASON = "Please sign me in to login.example: it asks for a code from your phone.";

async function fakeHelp(page: Page, agentId: string) {
  await page.route("**/api/session", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    await route.fulfill({ response: res, json: { ...body, features: { ...(body.features ?? {}), browser: true } } });
  });
  // Its browser is running, as it would be while it waits for the owner; the page asks only running browsers for their state.
  await page.route("**/api/agents", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const res = await route.fetch();
    const body = (await res.json()) as { agents: Array<{ id: string }> };
    await route.fulfill({ response: res, json: { ...body, agents: body.agents.map((a) => (a.id === agentId ? { ...a, browserStatus: "running" } : a)) } });
  });
  // Take control is answered here too (a newer state than the request), and the view follows it, so the owner's controls can be checked on screen.
  let held = false;
  const view = () => (held
    ? { agentId, running: true, active: true, holder: "owner", since: "2026-12-05T10:05:00.000Z", helpPending: false, session: 1, host: "login.example", title: "Sign in" }
    : { agentId, running: true, active: true, holder: "agent", since: T0, helpPending: true, helpReason: REASON, session: 1, host: "login.example", title: "Sign in" });
  await page.route(`**/api/agents/${agentId}/browser`, (route) => route.fulfill({ json: view() }));
  await page.route(`**/api/agents/${agentId}/browser/take`, (route) => { held = true; return route.fulfill({ json: view() }); });
  await page.route(`**/api/agents/${agentId}/browser/live`, (route) => route.abort());
  await page.route(`**/api/agents/${agentId}/browser/screenshot*`, (route) => route.fulfill({ status: 404, body: "" }));
}

test.describe("browser help request", () => {
  test.describe.configure({ mode: "serial" });
  test.beforeAll(async () => { await srv.setup(); });
  test.afterAll(async () => { await srv.teardown(); });

  for (const [width, height] of [[1280, 800], [390, 844]] as const) {
    test(`the owner sees the request in another chat and opens the agent's browser (${width})`, async ({ page }) => {
      const { request, csrf, cookies } = await srv.owner();
      const mk = async (name: string) => (await request.post("/api/agents", { data: { name, providerId: "fake" }, headers: { [CSRF]: csrf } })).json();
      const asker = await mk(`Ask${Math.random().toString(36).slice(2, 7)}`);
      const other = await mk(`Oth${Math.random().toString(36).slice(2, 7)}`);
      expect((await request.patch(`/api/agents/${asker.id}`, { data: { web: true }, headers: { [CSRF]: csrf } })).status()).toBe(200);
      expect((await request.patch(`/api/agents/${asker.id}`, { data: { browser: true }, headers: { [CSRF]: csrf } })).status()).toBe(200);
      await page.context().addCookies(cookies);
      await fakeHelp(page, asker.id);
      await page.setViewportSize({ width, height });

      await page.goto(`${srv.base()}/c/${other.dmId}`);
      const ask = page.getByTestId(`browser-help-ask-${asker.id}`);
      await expect(ask).toContainText(`${asker.name} needs your help in its browser.`);
      await expect(ask.getByTestId("browser-help-ask-reason")).toHaveText(REASON);
      await expect(page.getByTestId("browser-panel")).toHaveCount(0); // not this chat's agent: no view opens by itself here
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: test.info().outputPath(`help-notice-${width}.png`) });
      if (width >= 1280) await expect(page.getByTestId("help-tag")).toHaveText("Needs you");

      await page.getByTestId(`browser-help-open-${asker.id}`).click();
      await expect(page).toHaveURL(new RegExp(`/c/${asker.dmId}$`));
      const panel = page.getByTestId("browser-panel");
      await expect(panel).toBeVisible();
      await expect(page.getByTestId("browser-help-reason")).toHaveText(REASON);
      await expect(page.getByTestId("browser-take")).toBeVisible();
      // The status names the agent and is never cut off; it never pushes Close out of the panel (commander, B4).
      const holder = page.getByTestId("browser-holder");
      await expect(holder).toContainText(`${asker.name} needs your help`);
      expect(await holder.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      const box = (await panel.boundingBox())!, close = (await page.getByTestId("browser-close").boundingBox())!;
      expect(close.x + close.width).toBeLessThanOrEqual(box.x + box.width + 1);
      expect(close.x).toBeGreaterThanOrEqual(box.x);
      // Expand and Close stay on the status's line in both views, and the mode label never sits under them (commander).
      for (const view of ["small", "expanded"] as const) {
        // After Expand, wait for the expanded view itself (its Shrink button), then read the two buttons together until the
        // layout has settled: one read right after the click could catch the panel moving (47.8 px apart under release load,
        // commander's kept log), and the regex matched the old Expand button before the switch.
        if (view === "expanded") {
          await page.getByRole("button", { name: "Expand the browser view" }).click();
          await expect(page.getByRole("button", { name: "Shrink the browser view" })).toBeVisible();
        }
        const toggle = page.getByRole("button", { name: view === "expanded" ? "Shrink the browser view" : "Expand the browser view" });
        await expect.poll(async () => {
          const [e, c] = await Promise.all([toggle.boundingBox(), page.getByTestId("browser-close").boundingBox()]);
          return e && c ? Math.abs(c.y - e.y) : Infinity;
        }, { message: `Expand and Close on one line (${view})`, timeout: 5000 }).toBeLessThanOrEqual(2);
        const expand = (await toggle.boundingBox())!;
        const mode = page.getByTestId("browser-mode");
        if (await mode.isVisible()) {
          const m = (await mode.boundingBox())!;
          expect(m.x + m.width).toBeLessThanOrEqual(expand.x + 1);
        }
      }
      await page.getByRole("button", { name: "Shrink the browser view" }).click();
      // The mode label is text, never squeezed into the 8 px presence dot that the page's .live class draws (commander).
      const modeBox = (await page.getByTestId("browser-mode").boundingBox());
      if (modeBox && width >= 1280) expect(modeBox.width).toBeGreaterThan(20);
      // On a phone the small view shows Live as its red dot alone, still named for screen readers (commander, 390).
      // Here the live view is refused, so the mode is Screenshots, which a phone keeps for the note below the picture.
      if (width < 1280) {
        const text = await page.getByTestId("browser-mode").textContent();
        if (text === "Live") expect(modeBox?.width ?? 0).toBeGreaterThanOrEqual(7);
        else expect(modeBox).toBeNull();
      }
      // After Take control, the hand-back note has its visible label and a full-height box like the field above it (commander).
      await page.getByTestId("browser-take").click();
      await expect(page.getByTestId("browser-holder")).toHaveText("You have control");
      const noteBox = (await page.getByTestId("browser-release-note").boundingBox())!;
      const typeBox = (await page.getByTestId("browser-type-text").boundingBox())!;
      expect(noteBox.height).toBeGreaterThanOrEqual(typeBox.height - 1);
      await expect(page.getByTestId("browser-release-note-label")).toContainText(`Note for ${asker.name} (optional)`);
      await page.screenshot({ path: test.info().outputPath(`owner-${width}.png`) });
      await expect(page.getByTestId("browser-help-notice")).toHaveCount(0);
      await page.screenshot({ path: test.info().outputPath(`help-open-${width}.png`) });
    });
  }
});
