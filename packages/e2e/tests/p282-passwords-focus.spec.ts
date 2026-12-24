import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

// #282 [automapal-orcie-fe-2]: Passwords by keyboard at 390, in en and zh-CN. After a grant (to an agent with sudo too), a
// grant from an agent's request, and a delete, focus is on a real control, never the page, and nothing scrolls sideways.
// A server of its own: vault writes need an owner who passed 2FA (D56).
// axe-core 4.11 (WCAG 2.0/2.1/2.2 A and AA, plus best-practice) was run by hand on the list, an open panel with the switches, the
// delete step, the edit form with Save hovered, both add forms and the request line, in en and zh-CN at 390 and 1280. It found
// heading-order (the grants h3 under the h1), Needs you's text outside its label at 1280, and white on #f1f1f1 on a hovered
// primary button (the base hover rule outranked it); with the fixes the 28 runs show no violations (2026-12-24).
const srv = ownServer("fe2-p282-pw");
const LOCALES = ["en", "zh-CN"] as const;
const uniq = () => Math.random().toString(36).slice(2, 7);
const SECRET = "p282Canary9";

const sideways = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const onBody = (p: Page) => p.evaluate(() => document.activeElement === document.body || document.activeElement === null);
async function tabTo(page: Page, testId: string) {
  const el = page.getByTestId(testId);
  for (let i = 0; i < 80 && !(await el.evaluate((e) => e === document.activeElement)); i++) await page.keyboard.press("Tab");
  await expect(el).toBeFocused();
}
async function agent(request: APIRequestContext, csrf: string, name: string, sudo = false) {
  const made = await request.post("/api/agents", { data: { name, providerId: "fake" }, headers: { [CSRF]: csrf } });
  expect(made.status()).toBe(201);
  const a = (await made.json()) as { id: string; dmId: string };
  if (sudo) expect((await request.put(`/api/agents/${a.id}/sudo`, { data: { on: true }, headers: { [CSRF]: csrf } })).ok()).toBe(true);
  return a;
}
async function login(request: APIRequestContext, csrf: string, service: string, url: string) {
  expect((await request.post("/api/vault", { data: { service, account: "me@example.com", secret: SECRET, url }, headers: { [CSRF]: csrf } })).ok()).toBe(true);
}
async function openPage(page: Page, locale: string, cookies: Parameters<ReturnType<Page["context"]>["addCookies"]>[0], path = "/settings/passwords") {
  await page.context().addCookies(cookies);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript((l) => { try { localStorage.setItem("orcie.locale", l); } catch { /* none */ } }, locale);
  await page.goto(`${srv.base()}${path}`);
  await expect(page.locator("html")).toHaveAttribute("lang", locale);
}

test.describe("#282 Passwords focus", () => {
  test.describe.configure({ mode: "serial" });
  test.beforeAll(async () => { await srv.setup(); });
  test.afterAll(async () => { await srv.teardown(); });

  for (const locale of LOCALES) {
    test(`granting and taking back by keyboard keeps focus on the switch, sudo agent too (${locale})`, async ({ page }) => {
      const { request, csrf, cookies } = await srv.owner();
      const su = `Su${uniq()}`;
      await agent(request, csrf, su, true);
      const service = `g${uniq()}`;
      await login(request, csrf, service, "https://login.example/signin");
      await openPage(page, locale, cookies);
      await tabTo(page, `vault-open-${service}`);
      await page.keyboard.press("Enter");
      await expect(page.getByTestId(`vault-sudo-${service}-${su}`)).toBeVisible();
      const sw = page.getByTestId(`vault-grant-${service}-${su}`);
      await tabTo(page, `vault-grant-${service}-${su}`);
      await page.keyboard.press("Space");
      await expect(sw).toBeChecked();
      await expect(sw).toHaveAttribute("aria-disabled", "false");
      await expect(page.getByTestId(`vault-who-${service}`)).toContainText(su);
      await expect(sw).toBeFocused();
      await page.keyboard.press("Space");
      await expect(sw).not.toBeChecked();
      await expect(sw).toHaveAttribute("aria-disabled", "false");
      await expect(sw).toBeFocused();
      expect(await sideways(page)).toBe(0);
      await page.screenshot({ path: test.info().outputPath(`p282-grant-${locale}.png`), fullPage: true });
    });

    test(`granting from an agent's request moves focus to its switch, now on (${locale})`, async ({ page }) => {
      const { request, csrf, cookies } = await srv.owner();
      const name = `Ask${uniq()}`;
      const a = await agent(request, csrf, name);
      const host = `portal${uniq()}.example.net`;
      const service = `a${uniq()}`;
      await login(request, csrf, service, `https://${host}/login`);
      // [automapal-orcie-fe-2] Every step waits on state (release 7412d69a failed here under load): the script is this agent's
      // only, so another agent's late turn can't take it; the card is the request's own; Enter goes only to an enabled, focused
      // button; and focus is checked only after the grants PUT answered and the page settled.
      expect((await srv.control("POST", "/api/test/script", { agentId: a.id, replies: [{ text: "asked", tools: [{ name: "vault_request", args: { site: `https://${host}/login`, reason: "invoices" } }] }] })).status).toBe(200);
      expect((await request.post(`/api/conversations/${a.dmId}/messages`, { data: { text: "go", clientMessageId: `p282-${uniq()}` }, headers: { [CSRF]: csrf } })).ok()).toBe(true);
      let id = 0;
      await expect.poll(async () => {
        const r = (await (await request.get(`/api/requests?state=all&agentId=${a.id}`)).json()) as { requests: { id: number; kind: string; state: string }[] };
        const q = r.requests.find((x) => x.kind === "password" && x.state === "open");
        id = q?.id ?? 0;
        return id > 0;
      }, { message: "the agent's password request is open", timeout: 45_000, intervals: [500, 1000] }).toBe(true);

      await openPage(page, locale, cookies, "/needs");
      const card = page.locator(`[data-testid="request-card"][data-id="${id}"]`);
      await expect(card, "the request's card is on Needs you").toBeVisible({ timeout: 15_000 });
      await card.getByTestId("request-add-password").click();
      await expect(page.getByTestId("passwords-page"), "Passwords opened").toBeVisible();
      await expect(page.getByTestId("vault-ask-site"), "the request line names the site").toHaveText(`https://${host}`);
      await expect(page.getByTestId(`vault-panel-${service}`), "the matching login is open").toBeVisible();
      expect(await sideways(page)).toBe(0);
      const grant = page.getByTestId("vault-ask-grant");
      await expect(grant, "the grant button is ready").toHaveAttribute("aria-disabled", "false");
      await grant.focus();
      await expect(grant, "the grant button has focus before Enter").toBeFocused();
      const put = page.waitForResponse((r) => r.request().method() === "PUT" && /\/api\/vault\/[^/]+\/grants$/.test(new URL(r.url()).pathname));
      await page.keyboard.press("Enter");
      expect((await put).ok(), "the grants PUT succeeded").toBe(true);
      const sw = page.getByTestId(`vault-grant-${service}-${name}`);
      await expect(page.getByTestId("vault-ask-grant"), "the request line is gone").toHaveCount(0);
      await expect(sw, "the agent's switch is on").toBeChecked();
      await expect(sw, "the switch is enabled again").toHaveAttribute("aria-disabled", "false");
      // [automapal-orcie-fe-2] Polls the focused element's testid, so a failure names where focus is (r3/r4 failed only in the
      // full e2e run, with no page snapshot).
      await expect.poll(() => page.evaluate(() => { const e = document.activeElement; return e?.getAttribute("data-testid") ?? e?.tagName ?? "none"; }),
        { message: "focus moved to the agent's switch", timeout: 10_000 }).toBe(`vault-grant-${service}-${name}`);
      await expect(sw).toBeFocused();
      expect(await onBody(page)).toBe(false);
    });

    test(`deleting by keyboard moves focus to Add password (${locale})`, async ({ page }) => {
      const { request, csrf, cookies } = await srv.owner();
      const service = `d${uniq()}`;
      await login(request, csrf, service, "https://login.example/signin");
      await openPage(page, locale, cookies);
      await tabTo(page, `vault-open-${service}`);
      await page.keyboard.press("Enter");
      await tabTo(page, `vault-remove-${service}`);
      await page.keyboard.press("Enter");
      await expect(page.getByTestId(`vault-remove-confirm-${service}`)).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(page.getByTestId(`vault-remove-cancel-${service}`)).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page.getByTestId(`vault-remove-${service}`)).toBeFocused();
      await page.keyboard.press("Enter");
      await page.keyboard.press("Enter");
      await expect(page.getByTestId(`vault-entry-${service}`)).toHaveCount(0);
      await expect(page.getByTestId("vault-add").first()).toBeFocused();
      expect(await sideways(page)).toBe(0);
    });
  }
});
