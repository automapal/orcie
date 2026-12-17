import { expect, test, type Page } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

// Owner request (screenshot: 'automapal-' / 'general-manager' wrapped): on Passwords, an opened entry's 'Agents that can use
// it' tree takes the card's full width, each agent's name stays on one line, and the switches line up per depth. Long names
// (30+ characters) on three levels, real agents on their own server, the login list mocked (example site only, no secrets).
// 1280 and 390. Author: automapal-frontend-dev.
const srv = ownServer("fe-passwords-tree-names");
test.beforeAll(async () => { await srv.setup(); });
test.afterAll(async () => { await srv.teardown(); });
const AT = "2026-12-01T09:00:00.000Z";
const svc = "supplier portal";
const noOverflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  test(`Passwords grant tree: full width, one-line names at ${w}`, async ({ page }) => {
    const { request, csrf, cookies } = await srv.owner();
    const headers = { [CSRF]: csrf };
    const make = async (name: string, manager = "") => {
      const r = await request.post("/api/agents", { data: { name, providerId: "fake" }, headers });
      expect(r.status(), name).toBe(201);
      const id = ((await r.json()) as { id: string }).id;
      if (manager) expect((await request.patch(`/api/agents/${id}`, { data: { org: { manager } }, headers })).status()).toBe(200);
      return id;
    };
    const top = `automapal-general-manager-org-${w}`; // 30+ characters
    const mid = `automapal-backend-team-lead-${w}`;
    const low = `automapal-backend-developer-two-${w}`;
    const sib = `automapal-frontend-developer-${w}`;
    const t = await make(top);
    const m = await make(mid, t);
    await make(low, m);
    await make(sib, m);
    for (const n of [top, mid, low, sib]) expect(n.length).toBeGreaterThanOrEqual(30);
    await page.context().addCookies(cookies);
    await page.setViewportSize({ width: w, height: h });
    const entry = { id: "v_treenames000000", service: svc, account: "orders@example.com", url: "https://portal.supplier.example/login", grantedTo: [], short: false, createdAt: AT, updatedAt: AT, kind: "login", grantPrefixes: [], excludePrefixes: [] };
    await page.route("**/api/vault", (r) => r.request().method() === "GET" ? r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ entries: [entry] }) }) : r.continue());
    await page.goto(`${srv.base()}/`);
    await page.getByTestId("open-passwords").click();
    await page.getByTestId(`vault-open-${svc}`).click();
    const grants = page.getByTestId(`vault-grants-${svc}`);
    await expect(page.getByTestId(`vault-grant-${svc}-${low}`)).toBeVisible();

    // The tree takes the card's full width (it sat in one cell of a 160px grid).
    const [card, tree] = await Promise.all([grants.boundingBox(), grants.locator(".org-tree-list").boundingBox()]);
    expect(tree!.width, "the tree uses the card's width").toBeGreaterThanOrEqual(card!.width - 2);

    // Each name is one line: its box is one line high, and at 1280 nothing is cut, so no title.
    const names = grants.getByTestId("vault-agent-name");
    const info = await names.evaluateAll((els) => els.map((el) => {
      const e = el as HTMLElement; const lh = parseFloat(getComputedStyle(e).lineHeight) || 20;
      return { text: e.textContent!, oneLine: e.getBoundingClientRect().height <= lh * 1.5, cut: e.scrollWidth > e.clientWidth + 1, title: e.title };
    }));
    const ours = info.filter((i) => i.text.endsWith(String(w)));
    expect(ours).toHaveLength(4);
    for (const i of ours) {
      expect(i.oneLine, `${i.text} on one line`).toBe(true);
      expect(i.title, `${i.text}: a title only when cut`).toBe(i.cut ? i.text : "");
      if (w >= 1280) expect(i.cut, `${i.text} fits at 1280`).toBe(false);
    }

    // The switches line up per depth: the two at depth 2 share an x, each level is further right.
    const x = async (n: string) => (await page.getByTestId(`vault-grant-${svc}-${n}`).boundingBox())!.x;
    expect(Math.abs((await x(low)) - (await x(sib)))).toBeLessThanOrEqual(0.5);
    expect(await x(low)).toBeGreaterThan(await x(mid));
    expect(await x(mid)).toBeGreaterThan(await x(top));
    expect(await noOverflow(page)).toBe(0);
    await grants.scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath(`passwords-tree-names-${w}.png`), fullPage: true });
  });
}
