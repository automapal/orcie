import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page, type Route } from "@playwright/test";
import { ownServer } from "./own-server";

// #1538 [automapal-orcie-frontend] (docs/design/plugin-store.md §5): the update card on an installed row, at 1280 and 390, en and
// 简体中文. An update that asks for more (update.moreGrants) lists what was approved and the new grants to tick, and offers Not now,
// which closes the card and keeps the row held (also after the next poll); Review update reopens it and Update sends the ticked
// grants. An update that asks for nothing more has neither the list nor Not now. /api/plugins and the package calls are mocked in
// §5's shape. If ORCIE_AXE names an axe.min.js file, each state is also checked with axe (0 violations). ORCIE_SHOTS=<dir> saves screenshots.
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

const grants = (net: string[]) => ({ ports: {}, net, secrets: [] as string[], people: [] as string[] });
const kook = (over: Record<string, unknown> = {}) => ({
  id: "kook", name: "Kook", version: "1.0.0", author: "Kook Labs", badge: "verified", state: "running", signInOnly: 0,
  grants: grants(["www.kookapp.cn"]), slots: [], ...over,
});
const pkg = (moreGrants: boolean) => ({
  pendingId: "pend_kook_110", badge: "verified",
  manifest: { id: "kook", name: "Kook", version: "1.1.0", author: "Kook Labs", net: moreGrants ? ["www.kookapp.cn", "img.kookapp.cn"] : ["www.kookapp.cn"] },
  update: { from: "1.0.0", moreGrants, newGrants: grants(moreGrants ? ["img.kookapp.cn"] : []) },
});
const srv = ownServer("fe-1538-more");
test.beforeAll(async () => { await srv.setup(); });
test.afterAll(async () => { await srv.teardown(); });

for (const [w, h] of [[1280, 800], [390, 844]] as const) for (const zh of [false, true]) {
  const tag = `${w}${zh ? "-zh" : "-en"}`;
  const t = (en: string, cn: string) => (zh ? cn : en);
  const setUp = async (page: Page, moreGrants: boolean) => {
    const state = { list: { docker: true, plugins: [kook()] }, reads: 0, approved: [] as unknown[] };
    await page.context().addCookies((await srv.owner()).cookies);
    await page.setViewportSize({ width: w, height: h });
    if (zh) await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
    await page.route(/\/api\/local\/mcp(\?|$)/, (r) => r.fulfill({ json: { servers: [], connectors: [] } }));
    await page.route(/\/api\/plugins$/, (r: Route) => { state.reads++; return r.fulfill({ json: state.list }); });
    await page.route(/\/api\/plugins\/packages$/, (r: Route) => r.fulfill({ json: pkg(moreGrants) }));
    await page.route(/\/api\/plugins\/packages\/pend_kook_110$/, (r: Route) =>
      r.request().method() === "GET" ? r.fulfill({ json: pkg(moreGrants) }) : r.fulfill({ status: 204 }));
    await page.route(/\/api\/plugins\/kook\/approve$/, (r: Route) => {
      const body = r.request().postDataJSON() as { grants: ReturnType<typeof grants> };
      state.approved.push(body);
      const next = kook({ version: "1.1.0", grants: body.grants });
      state.list = { docker: true, plugins: [next] };
      return r.fulfill({ json: next });
    });
    await page.goto(`${srv.base()}/settings/connectors`);
    const row = page.locator('[data-testid="plugins-row"][data-plugin="kook"]');
    await row.getByTestId("plugins-update").click();
    await row.getByTestId("plugins-install-file").setInputFiles({ name: "kook-1.1.0.orcieplugin", mimeType: "application/octet-stream", buffer: Buffer.from("stub") });
    await row.getByTestId("plugins-install-check").click();
    await expect(row.getByTestId("plugins-update-confirm")).toBeVisible();
    return { state, row, card: row.getByTestId("plugins-install-card") };
  };

  test(`#1538 update card, more grants: Not now keeps it held, Update applies the ticked grants ${tag}`, async ({ page }) => {
    const { state, row, card } = await setUp(page, true);
    await expect(card).toContainText(t("This version asks for more than the one installed.", "此版本请求的权限比已安装版本多。"));
    await expect(card).toContainText(t("What you approved", "你已批准的权限"));
    await expect(card.locator("legend")).toHaveText(t("New in this version", "此版本新增"));
    const tick = card.getByTestId("plugins-grant");
    await expect(tick).toHaveCount(1);
    await expect(tick).toHaveAttribute("data-grant", "net:img.kookapp.cn");
    await expect(tick).toBeChecked();
    await expect(card.locator(".plugins-grant-line")).toContainText(t("Connect to img.kookapp.cn (HTTPS only)", "连接到 img.kookapp.cn（仅 HTTPS）"));
    await expect(row.getByTestId("plugins-update-notnow")).toHaveText(t("Not now", "暂不"));
    await card.scrollIntoViewIfNeeded();
    await check(page, `${tag}-more`);

    // Not now: the card closes, the upload is kept and the row is held (the tab counts it), also after the next read.
    await row.getByTestId("plugins-update-notnow").click();
    await expect(card).toHaveCount(0);
    await expect(row.getByTestId("plugins-update-review")).toBeVisible();
    await expect(page.getByTestId("plugins-tab-installed-count")).toHaveText("1");
    const reads = state.reads;
    await expect.poll(() => state.reads, { timeout: 15_000 }).toBeGreaterThan(reads);
    await expect(row.getByTestId("plugins-update-review")).toBeVisible();
    await expect(page.getByTestId("plugins-tab-installed-count")).toHaveText("1");
    await check(page, `${tag}-notnow`);

    // Review update reopens it; Update sends what was approved plus the ticked new host.
    await row.getByTestId("plugins-update-review").click();
    await expect(card.getByTestId("plugins-grant")).toBeChecked();
    await row.getByTestId("plugins-update-confirm").click();
    await expect(card).toHaveCount(0);
    expect(state.approved).toEqual([{ pendingId: "pend_kook_110", grants: grants(["www.kookapp.cn", "img.kookapp.cn"]), secrets: {} }]);
    await expect(page.getByTestId("plugins-note")).toHaveText(t("Kook is now version 1.1.0.", "Kook 已更新到 1.1.0。"));
    await expect(page.getByTestId("plugins-tab-installed-count")).toHaveCount(0);
    await expect(row.getByTestId("plugins-update-review")).toHaveCount(0);
    await check(page, `${tag}-applied`);
  });

  test(`#1538 update card, nothing more: no extra list and no Not now ${tag}`, async ({ page }) => {
    const { card, row } = await setUp(page, false);
    await expect(card).toContainText(t("Update Kook from 1.0.0 to 1.1.0?", "将 Kook 从 1.0.0 更新到 1.1.0？"));
    await expect(card.getByTestId("plugins-grant")).toHaveCount(0);
    await expect(card.locator("legend")).toHaveCount(0);
    await expect(card).not.toContainText(t("What you approved", "你已批准的权限"));
    await expect(row.getByTestId("plugins-update-notnow")).toHaveCount(0);
    await card.scrollIntoViewIfNeeded();
    await check(page, `${tag}-plain`);
  });
}
