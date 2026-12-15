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
const sup = "supplier portal", ana = "analytics", shop = "test shop", stat = "status page";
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
    // Commander's check: only Passwords is marked in the sidebar (the screenshot waits for the 0.12 s background fade).
    await expect(page.getByTestId("open-passwords")).toHaveAttribute("aria-current", "page");
    await expect(page.getByTestId("open-home")).not.toHaveAttribute("aria-current", "page");
    await page.mouse.move(w - 5, h - 5);
    await page.waitForTimeout(300);
    expect(await noOverflow(page)).toBe(0);
    await page.screenshot({ path: test.info().outputPath(`d122-passwords-empty-${w}.png`), fullPage: true });

    // The list.
    const list = [
      row(1, sup, "orders@example.com", "https://portal.supplier.example/login", [mia, theo], { ago: 3 * 3600_000, by: mia }),
      row(2, ana, "reports@example.com", "https://analytics.example/signin", [theo], { ago: 2 * 86400_000, by: theo }),
      row(3, shop, "qa-buyer@example.com", "https://shop.example/account/login", []),
      row(4, stat, "ops@example.com", "https://status.example/admin", [mia], { ago: 20 * 60_000, by: mia }),
    ];
    await page.unroute("**/api/vault");
    await page.route("**/api/vault", (r) => r.request().method() === "GET" ? r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ entries: list }) }) : r.continue());
    await page.reload();
    await expect(page.getByTestId("vault-list")).toBeVisible();
    await expect(page.getByTestId(`vault-open-${sup}`)).toContainText("portal.supplier.example");
    await expect(page.getByTestId(`vault-who-${sup}`)).toHaveText(`Used by Mia${w}, Theo${w}.`);
    await expect(page.getByTestId(`vault-used-${sup}`)).toHaveText(`Last used 3 h ago by Mia${w}`);
    await expect(page.getByTestId(`vault-used-${shop}`)).toHaveCount(0);
    expect(await noOverflow(page)).toBe(0);
    await page.screenshot({ path: test.info().outputPath(`d122-passwords-list-${w}.png`), fullPage: true });

    // The row says it opens: an Open label with a 20px caret.
    const chev = page.getByTestId(`vault-open-${sup}`).locator(".vault-chevron");
    await expect(chev).toHaveText("Open");
    expect((await chev.locator("svg").boundingBox())!.width).toBeGreaterThanOrEqual(16);
    // One login's panel: the site, the agent switches, Edit and Delete.
    await page.getByTestId(`vault-open-${sup}`).click();
    const panel = page.getByTestId(`vault-panel-${sup}`);
    await expect(panel).toBeVisible();
    await expect(page.getByTestId(`vault-grant-${sup}-Mia${w}`)).toBeChecked();
    await expect(page.getByTestId(`vault-edit-${sup}`)).toBeVisible();
    await expect(page.getByTestId(`vault-remove-${sup}`)).toBeVisible();
    if (w === 390) {
      for (const id of [`vault-grant-${sup}-Mia${w}`, `vault-edit-${sup}`, `vault-remove-${sup}`, "vault-search", "vault-add"]) {
        const el = page.getByTestId(id);
        const box = (await (id.startsWith("vault-grant-") ? el.locator("xpath=ancestor::label[1]") : el).boundingBox())!;
        expect(box.height, id).toBeGreaterThanOrEqual(40);
        expect(box.x + box.width, id).toBeLessThanOrEqual(390);
      }
    }
    expect(await noOverflow(page)).toBe(0);
    await page.screenshot({ path: test.info().outputPath(`d122-passwords-panel-${w}.png`), fullPage: true });

    // Delete asks first.
    await page.getByTestId(`vault-remove-${sup}`).click();
    await expect(page.getByTestId(`vault-remove-ask-${sup}`)).toContainText("The agents using it lose it too.");
    await page.screenshot({ path: test.info().outputPath(`d122-passwords-delete-${w}.png`), fullPage: true });
    await page.getByTestId(`vault-remove-cancel-${sup}`).click();

    // Search, by agent name.
    await page.getByTestId("vault-search").fill(`theo${w}`);
    await expect(page.getByTestId(`vault-entry-${ana}`)).toBeVisible();
    await expect(page.getByTestId(`vault-entry-${stat}`)).toHaveCount(0);
    await page.getByTestId("vault-search").fill("nothing");
    await expect(page.getByTestId("vault-no-match")).toBeVisible();
  });
}
