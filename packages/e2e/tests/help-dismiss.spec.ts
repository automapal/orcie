import { expect, test, type Page } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

// #955 [automapal-orcie-fe-4]: each browser help notice has Dismiss, and Dismiss all with two or more. Dismiss calls
// POST .../browser/decline (answered here by the page's network layer: the sidecar needs Docker, as in browser-help-ui), the
// notice goes, and keyboard focus moves to the next request or the message box. Checked in English and 简体中文 at 390 px.
const srv = ownServer("qa-help-dismiss");
const T0 = "2026-12-05T10:00:00.000Z";

async function fakeHelp(page: Page, ids: readonly string[]) {
  const declined = new Set<string>();
  await page.route("**/api/session", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    await route.fulfill({ response: res, json: { ...body, features: { ...(body.features ?? {}), browser: true } } });
  });
  await page.route("**/api/agents", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const res = await route.fetch();
    const body = (await res.json()) as { agents: Array<{ id: string }> };
    await route.fulfill({ response: res, json: { ...body, agents: body.agents.map((a) => (ids.includes(a.id) ? { ...a, browserStatus: "running" } : a)) } });
  });
  for (const id of ids) {
    const view = () => ({ agentId: id, running: true, active: !declined.has(id), holder: "agent", since: T0, helpPending: !declined.has(id), ...(declined.has(id) ? {} : { helpReason: "a code" }), session: 1 });
    await page.route(`**/api/agents/${id}/browser`, (route) => route.fulfill({ json: view() }));
    await page.route(`**/api/agents/${id}/browser/decline`, (route) => { declined.add(id); return route.fulfill({ json: view() }); });
    await page.route(`**/api/agents/${id}/browser/live`, (route) => route.abort());
    await page.route(`**/api/agents/${id}/browser/screenshot*`, (route) => route.fulfill({ status: 404, body: "" }));
  }
  return declined;
}

test.describe("#955 dismiss browser help", () => {
  test.describe.configure({ mode: "serial" });
  test.beforeAll(async () => { await srv.setup(); });
  test.afterAll(async () => { await srv.teardown(); });

  for (const [locale, one, all] of [["en", "Dismiss", "Dismiss all"], ["zh-CN", "忽略", "全部忽略"]] as const) {
    test(`Dismiss and Dismiss all at 390 px (${locale})`, async ({ page }) => {
      const { request, csrf, cookies } = await srv.owner();
      const mk = async (name: string) => {
        const a = await (await request.post("/api/agents", { data: { name, providerId: "fake" }, headers: { [CSRF]: csrf } })).json();
        for (const data of [{ web: true }, { browser: true }]) expect((await request.patch(`/api/agents/${a.id}`, { data, headers: { [CSRF]: csrf } })).status()).toBe(200);
        return a as { id: string; dmId: string; name: string };
      };
      const tag = Math.random().toString(36).slice(2, 7);
      const [a, b, c] = [await mk(`Da${tag}`), await mk(`Db${tag}`), await mk(`Dc${tag}`)];
      const other = await (await request.post("/api/agents", { data: { name: `Do${tag}`, providerId: "fake" }, headers: { [CSRF]: csrf } })).json();
      await page.context().addCookies(cookies);
      await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), locale);
      const declined = await fakeHelp(page, [a.id, b.id, c.id]);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`${srv.base()}/c/${other.dmId}`);

      await expect(page.getByTestId(`browser-help-dismiss-${b.id}`)).toHaveText(one);
      await expect(page.getByTestId("browser-help-dismiss-all")).toHaveText(all);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await page.screenshot({ path: test.info().outputPath(`help-dismiss-${locale}-390.png`) });

      // One by keyboard: the request goes and focus lands on another request's Dismiss.
      await page.getByTestId(`browser-help-dismiss-${b.id}`).focus();
      await page.keyboard.press("Enter");
      await expect(page.getByTestId(`browser-help-ask-${b.id}`)).toHaveCount(0);
      expect(declined.has(b.id)).toBe(true);
      await expect(page.locator(":focus")).toHaveAttribute("data-testid", `browser-help-dismiss-${c.id}`); // the next one

      // The rest at once: the notice goes and focus is on the message box, not the page.
      await page.getByTestId("browser-help-dismiss-all").click();
      await expect(page.getByTestId("browser-help-notice")).toHaveCount(0);
      await expect(page.locator("#message-box")).toBeFocused();
      expect([...declined].sort()).toEqual([a.id, b.id, c.id].sort());
    });
  }
});
