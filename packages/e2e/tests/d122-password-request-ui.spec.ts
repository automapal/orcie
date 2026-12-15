import { expect, test, type Page } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

// D122 vault_request on the page (Author: automapal-frontend-dev), at 1280 and 390. A fake agent asks for a login with its
// scripted vault_request; Needs you shows the site it asked for and "Add the password…", which opens Passwords prefilled with
// that site and the agent ticked. Nothing is granted until Save; saving answers the request (the server matches the origin).
const noOverflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const srv = ownServer("fe-d122-pwreq");
test.beforeAll(async () => { await srv.setup(); });
test.afterAll(async () => { await srv.teardown(); });
const SECRET = "pwReqCanary77";

for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  test(`a password request, from Needs you to a saved login, at ${w}`, async ({ page }) => {
    const { request, csrf, cookies } = await srv.owner();
    const made = await request.post("/api/agents", { data: { name: `Ivy${w}`, providerId: "fake" }, headers: { [CSRF]: csrf } });
    expect(made.status()).toBe(201);
    const agent = (await made.json()) as { id: string; name: string; dmId: string };
    const site = `https://portal${w}.example.net`;

    // The agent asks, in a turn of its own DM.
    expect((await srv.control("POST", "/api/test/script", { replies: [{ text: "asked", tools: [{ name: "vault_request", args: { site: `${site}/login`, reason: "To download this month's invoices" } }] }] })).status).toBe(200);
    expect((await request.post(`/api/conversations/${agent.dmId}/messages`, { data: { text: "fetch the invoices", clientMessageId: `pr-${w}` }, headers: { [CSRF]: csrf } })).ok()).toBe(true);
    let id = 0;
    await expect.poll(async () => {
      const r = (await (await request.get(`/api/requests?state=all&agentId=${agent.id}`)).json()) as { requests: { id: number; kind: string; state: string; site?: string }[] };
      const q = r.requests.find((x) => x.kind === "password");
      id = q?.id ?? 0;
      return q ? `${q.state} ${q.site}` : "";
    }, { timeout: 20_000, intervals: [1000] }).toBe(`open ${site}`);

    await page.context().addCookies(cookies);
    await page.setViewportSize({ width: w, height: h });
    await page.goto(`${srv.base()}/needs`);
    const card = page.locator(`[data-testid="request-card"][data-id="${id}"]`);
    await expect(card).toHaveAttribute("data-kind", "password");
    await expect(card.getByTestId("request-site")).toHaveText(site);
    await expect(card).toContainText("To download this month's invoices");
    await expect(card.getByTestId("request-text")).toHaveCount(0);
    expect(await noOverflow(page)).toBe(0);
    await card.screenshot({ path: test.info().outputPath(`d122-pwreq-card-${w}.png`) });

    await card.getByTestId("request-add-password").click();
    await expect(page.getByTestId("passwords-page")).toBeVisible();
    await expect(page.getByTestId("vault-ask-site")).toHaveText(site);
    await expect(page.getByTestId("vault-service")).toHaveValue(`portal${w}.example.net`);
    await expect(page.getByTestId("vault-new-url")).toHaveValue(site);
    await expect(page.getByTestId("vault-ask-grant-new")).toBeChecked();
    expect(await noOverflow(page)).toBe(0);
    await page.screenshot({ path: test.info().outputPath(`d122-pwreq-passwords-${w}.png`), fullPage: true });
    // Still open: opening the page granted nothing.
    expect(((await (await request.get(`/api/vault`)).json()) as { entries: unknown[] }).entries.length).toBe(w === 1280 ? 0 : 1);

    await page.getByTestId("vault-new-account").fill("invoices@example.com");
    await page.getByTestId("vault-new-secret").focus();
    await page.keyboard.insertText(SECRET);
    await page.getByTestId("vault-new-save").click();
    await expect(page.getByTestId("vault-note")).toContainText(`and Ivy${w} can use it`);
    await expect(page.getByTestId(`vault-who-portal${w}.example.net`)).toHaveText(`Used by Ivy${w}.`);
    expect(await page.evaluate((c) => document.documentElement.outerHTML.includes(c), SECRET)).toBe(false);

    // The server answered the request, and Needs you shows it answered.
    await expect.poll(async () => {
      const r = (await (await request.get(`/api/requests?state=all&agentId=${agent.id}`)).json()) as { requests: { id: number; state: string }[] };
      return r.requests.find((x) => x.id === id)?.state;
    }, { timeout: 15_000, intervals: [1000] }).toBe("answered");
  });
}
