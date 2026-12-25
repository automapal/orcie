import { expect, test, type Page } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

// Owner request (2026-12-16, widened; Author: automapal-frontend-dev): every list of agents follows the org chart. Here the
// Passwords agent switches: real agents with a manager chain on their own server, the login list mocked (example sites only,
// no secrets). The switches come indented under their manager, a fold hides the reports and is kept after a reload. 1280 and 390.
const noOverflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const srv = ownServer("fe-org-tree-lists");
test.beforeAll(async () => { await srv.setup(); });
test.afterAll(async () => { await srv.teardown(); });
const AT = "2026-12-01T09:00:00.000Z";
const svc = "supplier portal";

for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  test(`Passwords agent switches as the org tree at ${w}`, async ({ page }) => {
    const { request, csrf, cookies } = await srv.owner();
    const headers = { [CSRF]: csrf };
    const make = async (name: string, manager = "") => {
      const r = await request.post("/api/agents", { data: { name, providerId: "fake" }, headers });
      expect(r.status(), name).toBe(201);
      const id = ((await r.json()) as { id: string }).id;
      if (manager) expect((await request.patch(`/api/agents/${id}`, { data: { org: { manager } }, headers })).status()).toBe(200);
      return id;
    };
    const lead = await make(`Lead${w}`);
    const ann = await make(`Ann${w}`, lead);
    await make(`Kit${w}`, ann);
    await make(`Bo${w}`, lead);
    await page.context().addCookies(cookies);
    await page.setViewportSize({ width: w, height: h });
    const entry = { id: "v_orgtree00000000", service: svc, account: "orders@example.com", url: "https://portal.supplier.example/login", grantedTo: [], short: false, createdAt: AT, updatedAt: AT, kind: "login", grantPrefixes: [], excludePrefixes: [] };
    await page.route("**/api/vault", (r) => r.request().method() === "GET" ? r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ entries: [entry] }) }) : r.continue());
    await page.goto(`${srv.base()}/`);
    await page.getByTestId("open-passwords").click();
    await page.getByTestId(`vault-open-${svc}`).click();
    const grants = page.getByTestId(`vault-grants-${svc}`);
    const mine = async () => (await grants.locator(".org-tree-list > li").evaluateAll((lis) => lis.map((li) => {
      const item = li.querySelector(".tree-item")!.cloneNode(true) as HTMLElement;
      item.querySelectorAll('[data-testid^="vault-sudo-"]').forEach((e) => e.remove()); // the "admin (sudo)" tag is not the name
      return `${(li as HTMLElement).dataset["depth"]}:${item.textContent!.trim()}`;
    })))
      .filter((s) => s.endsWith(String(w)));
    await expect.poll(mine).toEqual([`0:Lead${w}`, `1:Ann${w}`, `2:Kit${w}`, `1:Bo${w}`]);
    const x = async (n: string) => (await page.getByTestId(`vault-grant-${svc}-${n}`).boundingBox())!.x;
    const toggle = grants.locator(`[data-testid="org-toggle"][data-agent="${lead}"]`);
    // Layout is read until it holds: one read raced the list's re-layout under release load [automapal-orcie-be-3].
    await expect(async () => {
      expect(await x(`Kit${w}`)).toBeGreaterThan(await x(`Ann${w}`));
      expect(await x(`Ann${w}`)).toBeGreaterThan(await x(`Lead${w}`));
      const box = (await toggle.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(24);
      expect((await toggle.locator("svg").boundingBox())!.width).toBeGreaterThanOrEqual(16); // the commander: a 20px arrow, not a text triangle
      if (w < 700) expect(box.height).toBeGreaterThanOrEqual(44);
      expect(await noOverflow(page)).toBe(0);
    }).toPass({ timeout: 15_000 });
    await grants.scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath(`org-tree-passwords-open-${w}.png`), fullPage: true });
    await toggle.click();
    await expect.poll(mine).toEqual([`0:Lead${w}`]);
    await page.reload();
    await page.getByTestId(`vault-open-${svc}`).click();
    await expect.poll(mine).toEqual([`0:Lead${w}`]); // kept in this browser
    await page.screenshot({ path: test.info().outputPath(`org-tree-passwords-folded-${w}.png`), fullPage: true });

    // The same tree in Settings → Agents (sudo) and in Create a room's agent picker.
    const tree = (root: ReturnType<Page["getByTestId"]>, inner: string) => async () => (await root.locator("li.tree-li").evaluateAll((lis, sel) =>
      lis.map((li) => `${(li as HTMLElement).dataset["depth"]}:${(li.querySelector(sel) ?? li.querySelector(".tree-item"))!.textContent!.trim()}`), inner)).filter((t) => t.endsWith(String(w)));
    await page.goto(`${srv.base()}/settings/agents`);
    const sudo = page.getByTestId("sudo-agents");
    await expect.poll(tree(sudo, ".sudo-text strong")).toEqual([`0:Lead${w}`, `1:Ann${w}`, `2:Kit${w}`, `1:Bo${w}`]);
    await expect.poll(() => noOverflow(page)).toBe(0);
    await page.screenshot({ path: test.info().outputPath(`org-tree-sudo-${w}.png`), fullPage: true });
    await page.goto(`${srv.base()}/`);
    await page.getByRole("button", { name: "Create a room" }).first().click();
    const pick = page.locator(".pick-agents");
    await expect.poll(tree(pick, ".grow")).toEqual([`0:Lead${w}`, `1:Ann${w}`, `2:Kit${w}`, `1:Bo${w}`]);
    await expect.poll(() => noOverflow(page)).toBe(0);
    await page.screenshot({ path: test.info().outputPath(`org-tree-room-${w}.png`), fullPage: true });
  });
}
