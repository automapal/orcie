import { expect, test, type Page } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

// D122 (Author: automapal-frontend-dev): Passwords as its own sidebar page, at 1280 and 390, for the owner's look before the
// Settings sub-nav is built. Real agents; the list itself comes from a mocked GET /api/vault, since the server doesn't send the
// last use yet (lastUsedAt/lastUsedBy, asked of the backend). Example sites only, no secrets: no route ever returns one.
const noOverflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const srv = ownServer("fe-d122-passwords");
test.beforeAll(async () => { await srv.setup(); });
test.afterAll(async () => { await srv.teardown(); });

const AT = "2026-12-01T09:00:00.000Z";
const row = (n: number, service: string, account: string, url: string, grantedTo: string[], lastUsed?: { ago: number; by?: string }) => ({
  id: `v_d122${String(n).padStart(10, "0")}`, service, account, url, grantedTo, short: false, createdAt: AT, updatedAt: AT, kind: "login", grantPrefixes: [], excludePrefixes: [],
  ...(lastUsed ? { lastUsedAt: new Date(Date.now() - lastUsed.ago).toISOString(), ...(lastUsed.by ? { lastUsedBy: lastUsed.by } : {}) } : {}),
});

for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  test(`Passwords page at ${w}`, async ({ page }) => {
    const { request, csrf, cookies } = await srv.owner();
    const ids: string[] = [];
    for (const name of [`Mia${w}`, `Theo${w}`]) {
      const r = await request.post("/api/agents", { data: { name, providerId: "fake" }, headers: { [CSRF]: csrf } });
      expect(r.ok()).toBe(true);
      ids.push(((await r.json()) as { id: string }).id);
    }
    const [mia, theo] = ids as [string, string];
    await page.context().addCookies(cookies);
    await page.setViewportSize({ width: w, height: h });

    // Empty state, from the sidebar.
    await page.route("**/api/vault", (r) => r.request().method() === "GET" ? r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ entries: [] }) }) : r.continue());
    await page.goto(`${srv.base()}/`);
    await page.getByTestId("open-passwords").click();
    await expect(page.getByTestId("vault-empty")).toContainText("No passwords yet");
    expect(await noOverflow(page)).toBe(0);
    await page.screenshot({ path: test.info().outputPath(`d122-passwords-empty-${w}.png`), fullPage: true });

    // The list.
    const list = [
      row(1, "supplier portal", "orders@example.com", "https://portal.supplier.example/login", [mia, theo], { ago: 3 * 3600_000, by: mia }),
      row(2, "analytics", "reports@example.com", "https://analytics.example/signin", [theo], { ago: 2 * 86400_000, by: theo }),
      row(3, "test shop", "qa-buyer@example.com", "https://shop.example/account/login", []),
      row(4, "status page", "ops@example.com", "https://status.example/admin", [mia], { ago: 20 * 60_000, by: mia }),
    ];
    await page.unroute("**/api/vault");
    await page.route("**/api/vault", (r) => r.request().method() === "GET" ? r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ entries: list }) }) : r.continue());
    await page.reload();
    await expect(page.getByTestId("vault-list")).toBeVisible();
    await expect(page.getByTestId("vault-open-supplier portal")).toContainText("portal.supplier.example");
    await expect(page.getByTestId("vault-who-supplier portal")).toHaveText(`Used by Mia${w}, Theo${w}.`);
    await expect(page.getByTestId("vault-used-supplier portal")).toHaveText(`Last used 3 h ago by Mia${w}`);
    await expect(page.getByTestId("vault-used-test shop")).toHaveCount(0);
    expect(await noOverflow(page)).toBe(0);
    await page.screenshot({ path: test.info().outputPath(`d122-passwords-list-${w}.png`), fullPage: true });

    // One login's panel: the site, the agent switches, Edit and Delete.
    await page.getByTestId("vault-open-supplier portal").click();
    const panel = page.getByTestId("vault-panel-supplier portal");
    await expect(panel).toBeVisible();
    await expect(page.getByTestId(`vault-grant-supplier portal-Mia${w}`)).toBeChecked();
    await expect(page.getByTestId("vault-edit-supplier portal")).toBeVisible();
    await expect(page.getByTestId("vault-remove-supplier portal")).toBeVisible();
    if (w === 390) {
      for (const id of [`vault-grant-supplier portal-Mia${w}`, "vault-edit-supplier portal", "vault-remove-supplier portal", "vault-search", "vault-add"]) {
        const el = page.getByTestId(id);
        const box = (await (id.startsWith("vault-grant-") ? el.locator("xpath=ancestor::label[1]") : el).boundingBox())!;
        expect(box.height, id).toBeGreaterThanOrEqual(40);
        expect(box.x + box.width, id).toBeLessThanOrEqual(390);
      }
    }
    expect(await noOverflow(page)).toBe(0);
    await page.screenshot({ path: test.info().outputPath(`d122-passwords-panel-${w}.png`), fullPage: true });

    // Delete asks first.
    await page.getByTestId("vault-remove-supplier portal").click();
    await expect(page.getByTestId("vault-remove-ask-supplier portal")).toContainText("The agents using it lose it too.");
    await page.screenshot({ path: test.info().outputPath(`d122-passwords-delete-${w}.png`), fullPage: true });
    await page.getByTestId("vault-remove-cancel-supplier portal").click();

    // Search, by agent name.
    await page.getByTestId("vault-search").fill(`theo${w}`);
    await expect(page.getByTestId("vault-entry-analytics")).toBeVisible();
    await expect(page.getByTestId("vault-entry-status page")).toHaveCount(0);
    await page.getByTestId("vault-search").fill("nothing");
    await expect(page.getByTestId("vault-no-match")).toBeVisible();
  });
}
