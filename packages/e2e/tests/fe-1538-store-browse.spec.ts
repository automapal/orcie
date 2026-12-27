import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page, type Route } from "@playwright/test";
import { ownServer } from "./own-server";

// #1538 step 4 [automapal-orcie-frontend] (docs/design/plugin-store.md §6): Settings → Plugins → Browse at 1280 and 390, en and
// 简体中文: the list with its badges, search and categories, a stale list, an Install that opens the approval card on Installed,
// and Update on an installed row. The test server has no store, so /api/plugins and /api/plugins/store are mocked in §5's shape.
// If ORCIE_AXE names an axe.min.js file, each state is also checked with axe (0 violations). ORCIE_SHOTS=<dir> saves screenshots.
test.use({ bypassCSP: true, reducedMotion: "reduce" });
const AXE = process.env.ORCIE_AXE && existsSync(process.env.ORCIE_AXE) ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
const SHOTS = process.env.ORCIE_SHOTS ?? "";
async function check(page: Page, label: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${label}: overflow`).toBe(0);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${label.replace(/\W+/g, "-")}.png`, fullPage: true });
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (d: Document, o: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
    const r = await w.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  });
  expect(v, label).toEqual([]);
}

const grantsOf = (net: string[], secrets: string[], ports: string[]) => ({ net, secrets: secrets.map((name) => ({ name })), ports, people: [] });
const store = [
  { id: "acme-chat", name: "Acme Chat", author: "Acme Ltd", summary: { en: "Send alerts to an Acme Chat channel.", "zh-CN": "把提醒发送到 Acme Chat 频道。" },
    categories: ["notify"], latest: { version: "1.2.0", badge: "verified", grants: grantsOf(["api.acme.example"], ["ACME_TOKEN"], ["notify"]), size: 20480 } },
  { id: "kook", name: "Kook", author: "Kook Labs", summary: { en: "Notices and sign-in through Kook.", "zh-CN": "通过 Kook 接收通知并登录。" },
    categories: ["notify", "signin"], installed: { version: "1.0.0" }, update: { version: "1.1.0" },
    latest: { version: "1.1.0", badge: "verified", grants: grantsOf(["www.kookapp.cn"], ["KOOK_TOKEN"], ["notify", "signin"]), size: 40960 } },
  { id: "git-hooks", name: "Git hooks", author: "Someone", summary: { en: "Run a hook when an agent pushes." },
    categories: ["hooks"], latest: { version: "0.3.1", badge: "unverified", grants: grantsOf([], [], ["hooks"]), size: 8192 } },
];
const manifest = {
  id: "acme-chat", name: "Acme Chat", version: "1.2.0", author: "Acme Ltd", orcieApi: "^1", entry: "dist/index.js", runtime: "node20",
  ports: { notify: [{ id: "dm", label: "Acme DM" }] }, net: ["api.acme.example"], secrets: [{ name: "ACME_TOKEN", label: "API token", hosts: ["api.acme.example"] }],
};
const kook = {
  id: "kook", name: "Kook", version: "1.0.0", author: "Kook Labs", badge: "verified", state: "running", signInOnly: 0,
  grants: { ports: { notify: [{ id: "dm", label: "Kook DM" }] }, net: ["www.kookapp.cn"], secrets: ["KOOK_TOKEN"], people: [] },
  slots: [{ name: "KOOK_TOKEN", label: "Bot token", hosts: ["www.kookapp.cn"], set: true }],
};
const srv = ownServer("fe-1538-store");
test.beforeAll(async () => { await srv.setup(); });
test.afterAll(async () => { await srv.teardown(); });

for (const [w, h] of [[1280, 800], [390, 844]] as const) for (const zh of [false, true]) {
  const tag = `${w}${zh ? "-zh" : "-en"}`;
  const setUp = async (page: Page, view: Record<string, unknown>) => {
    await page.context().addCookies((await srv.owner()).cookies);
    await page.setViewportSize({ width: w, height: h });
    if (zh) await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
    await page.route(/\/api\/local\/mcp(\?|$)/, (r) => r.fulfill({ json: { servers: [], connectors: [] } }));
    await page.route(/\/api\/plugins$/, (r: Route) => r.fulfill({ json: { docker: true, plugins: [kook] } }));
    await page.route(/\/api\/plugins\/store(\?.*)?$/, (r: Route) => r.fulfill({ json: view }));
    await page.goto(`${srv.base()}/settings/connectors`);
    await page.getByTestId("plugins-tab-browse").click();
  };

  test(`#1538 Browse: the list, search and a category ${tag}`, async ({ page }) => {
    await setUp(page, { fetchedAt: "2026-12-27T09:00:00Z", autoUpdate: true, plugins: store });
    await expect(page.getByTestId("plugins-store-row")).toHaveCount(3);
    await page.getByTestId("plugins-store").scrollIntoViewIfNeeded();
    await expect(page.locator('[data-testid="plugins-store-row"][data-plugin="kook"]').getByTestId("plugins-store-grants")).toContainText(zh ? "让用户登录" : "Let people sign in");
    await check(page, `${tag}-browse`);
    await page.getByTestId("plugins-store-search").fill("acme");
    await expect(page.getByTestId("plugins-store-row")).toHaveCount(1);
    await check(page, `${tag}-search`);
    await page.getByTestId("plugins-store-search").fill("");
    await page.locator('[data-testid="plugins-store-category"][data-category="hooks"]').click();
    await expect(page.getByTestId("plugins-store-row")).toHaveCount(1);
    await page.getByTestId("plugins-store-search").fill("zzz");
    await expect(page.getByTestId("plugins-store-none")).toBeVisible();
    await check(page, `${tag}-none`);
  });

  test(`#1538 Browse: stale and offline ${tag}`, async ({ page }) => {
    await setUp(page, { stale: true, lastError: "timeout", plugins: store });
    await expect(page.getByTestId("plugins-store-stale")).toBeVisible();
    await check(page, `${tag}-stale`);
    await page.unroute(/\/api\/plugins\/store(\?.*)?$/);
    await page.route(/\/api\/plugins\/store(\?.*)?$/, (r: Route) => r.fulfill({ json: { offline: true, plugins: [] } }));
    await page.getByTestId("plugins-store-refresh").click();
    await expect(page.getByTestId("plugins-store-offline")).toBeVisible();
    await check(page, `${tag}-offline`);
  });

  test(`#1538 Browse: Install opens the approval card, Update the row's update card ${tag}`, async ({ page }) => {
    await setUp(page, { plugins: store });
    await page.route(/\/api\/plugins\/store\/acme-chat\/install$/, (r: Route) => r.fulfill({ json: { pendingId: "p_1", badge: "verified", manifest } }));
    await page.route(/\/api\/plugins\/store\/kook\/install$/, (r: Route) => r.fulfill({
      json: { pendingId: "p_2", badge: "verified", manifest: { ...manifest, id: "kook", name: "Kook", version: "1.1.0", author: "Kook Labs", net: ["www.kookapp.cn"], secrets: [{ name: "KOOK_TOKEN", label: "Bot token", hosts: ["www.kookapp.cn"] }] }, update: { from: "1.0.0", moreGrants: false } } }));
    await page.route(/\/api\/plugins\/(packages|pending)\/p_1$/, (r: Route) => r.fulfill({ status: 204 }));
    await page.locator('[data-testid="plugins-store-row"][data-plugin="acme-chat"]').getByTestId("plugins-store-install").click();
    await expect(page.getByTestId("plugins-install-card")).toBeVisible();
    await check(page, `${tag}-install`);
    await page.getByTestId("plugins-approve-cancel").click();
    await page.getByTestId("plugins-tab-browse").click();
    await page.locator('[data-testid="plugins-store-row"][data-plugin="kook"]').getByTestId("plugins-store-update").click();
    await expect(page.getByTestId("plugins-update-confirm")).toBeVisible();
    await check(page, `${tag}-update`);
  });

  test(`#1538 Browse: the Automatic updates switch ${tag}`, async ({ page }) => {
    await setUp(page, { autoUpdate: true, plugins: store });
    const bodies: unknown[] = [];
    let fail = false;
    await page.route(/\/api\/plugins\/store\/auto-update$/, (r: Route) => {
      bodies.push(r.request().postDataJSON());
      return fail ? r.fulfill({ status: 500, json: { code: "internal" } }) : r.fulfill({ json: { autoUpdate: (r.request().postDataJSON() as { on: boolean }).on } });
    });
    const sw = page.getByTestId("plugins-store-autoupdate");
    await expect(sw).toBeChecked();
    await sw.click();
    await expect(sw).not.toBeChecked();
    expect(bodies).toEqual([{ on: false }]);
    await sw.scrollIntoViewIfNeeded();
    await check(page, `${tag}-autoupdate-off`);
    fail = true;
    await sw.click();
    await expect(page.getByTestId("plugins-store-autoupdate-error")).toBeVisible();
    await expect(sw).not.toBeChecked();
    await check(page, `${tag}-autoupdate-error`);
  });
}
