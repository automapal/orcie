import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page, type Route } from "@playwright/test";
import { ownServer } from "./own-server";

// #1538 §9 choice 8 [automapal-orcie-frontend] (docs/design/plugin-store.md): Settings → Plugins → the Installed tab counts the
// installed rows with a held update, at 1280 and 390, en and 简体中文. Two held rows show "2" (hidden from screen readers) and the
// words "2 updates need approval" in the tab's name; when a poll of /api/plugins has none held, the count and words are gone.
// The auto-update switch's 500 is in fe-1538-store-browse.spec.ts. /api/plugins is mocked in §5's shape. If ORCIE_AXE names an
// axe.min.js file, each state is also checked with axe (0 violations). ORCIE_SHOTS=<dir> saves screenshots.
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

const noGrants = () => ({ ports: {}, net: [] as string[], secrets: [] as string[], people: [] as string[] });
const row = (id: string, over: Record<string, unknown> = {}) => ({
  id, name: id, version: "1.0.0", author: "Example", badge: "verified", state: "running", signInOnly: 0, grants: noGrants(), slots: [], ...over,
});
const held = (version: string) => ({ held: { version, newGrants: { ...noGrants(), net: ["api.example.com"] } }, pendingId: `pend_${version}` });
const srv = ownServer("fe-1538-held");
test.beforeAll(async () => { await srv.setup(); });
test.afterAll(async () => { await srv.teardown(); });

for (const [w, h] of [[1280, 800], [390, 844]] as const) for (const zh of [false, true]) {
  const tag = `${w}${zh ? "-zh" : "-en"}`;
  test(`#1538 the Installed tab counts held updates, gone at 0 after a poll ${tag}`, async ({ page }) => {
    await page.context().addCookies((await srv.owner()).cookies);
    await page.setViewportSize({ width: w, height: h });
    if (zh) await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
    const list = { docker: true, plugins: [row("ntfy-push", held("2.0.0")), row("kook"), row("webhook-notify", { ...held("1.4.0"), state: "held" })] };
    await page.route(/\/api\/local\/mcp(\?|$)/, (r) => r.fulfill({ json: { servers: [], connectors: [] } }));
    await page.route(/\/api\/plugins$/, (r: Route) => r.fulfill({ json: list }));
    await page.goto(`${srv.base()}/settings/connectors`);

    const tab = page.getByTestId("plugins-tab-installed");
    const name = zh ? "已安装" : "Installed";
    const words = zh ? "2 个更新需要批准" : "2 updates need approval";
    await expect(tab.getByTestId("plugins-tab-installed-count")).toHaveText("2");
    await expect(tab.getByTestId("plugins-tab-installed-count")).toHaveAttribute("aria-hidden", "true");
    await expect(tab.getByTestId("plugins-tab-installed-held")).toHaveText(words);
    await expect(page.getByRole("tab", { name: `${name} ${words}`, exact: true })).toHaveCount(1);
    await expect(page.getByTestId("plugins-tab-browse").getByTestId("plugins-tab-installed-count")).toHaveCount(0);
    await tab.scrollIntoViewIfNeeded();
    await check(page, `${tag}-held-2`);

    // The next read (PLUGINS_POLL_MS, 5 s) has nothing held: the tab is just its name again.
    list.plugins = [row("ntfy-push"), row("kook"), row("webhook-notify")];
    await expect(tab.getByTestId("plugins-tab-installed-count")).toHaveCount(0, { timeout: 15_000 });
    await expect(tab.getByTestId("plugins-tab-installed-held")).toHaveCount(0);
    await expect(page.getByRole("tab", { name, exact: true })).toHaveCount(1);
    await check(page, `${tag}-held-0`);
  });
}
