// #1440 [automapal-orcie-frontend]: the plugin lifecycle on the real server routes, nothing mocked (docs/design/plugins-settings-ui.md
// §8): an empty list, install the test package (plugin-package.ts) through Settings → Connectors, approve it with its secret and the
// unsigned tick, turn it off with the switch, then remove it. There is no remove control in the web yet, so remove is the owner's
// DELETE /api/plugins/:id and the page is read again. The e2e server has no plugin host, so turning a plugin on only stores the state.
// At 1280 px in English and 390 px in 简体中文; with ORCIE_AXE set, axe checks the plugins block at each step.
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";
import { testPackage } from "./plugin-package";
test.use({ bypassCSP: true, reducedMotion: "reduce" });
const AXE = process.env.ORCIE_AXE ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
const focusedId = (page: Page) => page.evaluate(() => { const e = document.activeElement as HTMLElement | null; return !e || e === document.body ? "BODY" : e.dataset.testid ?? e.tagName; });
async function check(page: Page, label: string, focus?: string) {
  if (focus) await expect.poll(() => focusedId(page), { message: `${label}: focus` }).toBe(focus);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${label}: overflow`).toBeLessThanOrEqual(0);
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
    const r = await w.axe.run({ include: [['[data-testid="plugins-installed"]']] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  });
  expect(v, `${label}: axe`).toEqual([]);
}
const srv = ownServer("fe-1440-real");
test.beforeAll(async () => { await srv.setup(); });
test.afterAll(async () => { await srv.teardown(); });

const SECRET = "e2e-echo-token-5b9e";
for (const [lang, width] of [["en", 1280], ["zh-CN", 390]] as const) test(`plugin list, install, approve, disable, remove on the real routes at ${width} px, ${lang}`, async ({ page }) => {
  test.setTimeout(120_000);
  const id = `e2e-echo-${width}`;
  const owner = await srv.owner();
  await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), lang);
  await page.context().addCookies(owner.cookies);
  await page.setViewportSize({ width, height: width === 390 ? 844 : 800 });
  await page.goto(`${srv.base()}/settings/connectors`);
  const block = page.getByTestId("plugins-installed");
  const row = block.locator(`[data-testid="plugins-row"][data-plugin="${id}"]`);

  // List: GET /api/plugins answers, and this plugin isn't in it.
  await expect(block).toBeVisible();
  await expect(block.getByTestId("plugins-loading")).toHaveCount(0);
  await expect(block.getByTestId("plugins-error")).toHaveCount(0);
  await expect(block.getByTestId("plugins-unserved")).toHaveCount(0);
  await expect(row).toHaveCount(0);
  await check(page, "list");

  // Install: the package goes up and the approval form reads its manifest back.
  await page.getByTestId("plugins-install").click();
  await page.getByTestId("plugins-install-file").setInputFiles(testPackage({ id }));
  await page.getByTestId("plugins-install-check").click();
  await expect(page.getByTestId("plugins-install-error")).toHaveCount(0);
  const form = page.getByTestId("plugins-approve");
  await expect(form).toBeVisible();
  await expect(form.getByTestId("plugins-badge")).toHaveAttribute("data-badge", "unsigned");
  await check(page, "approve form");

  // Approve: unsigned needs the tick; the secret goes up once.
  await page.getByTestId("plugins-approve-unsigned").check();
  await page.locator("[data-secret=ECHO_TOKEN]").fill(SECRET);
  await page.getByTestId("plugins-approve-submit").click();
  await expect(page.getByTestId("plugins-approve")).toHaveCount(0);
  await expect(row).toHaveCount(1);
  await expect(row.getByTestId("plugins-badge")).toHaveAttribute("data-badge", "unsigned");
  await expect(row.getByTestId("plugins-switch")).toBeChecked();
  expect(await page.evaluate(() => document.documentElement.outerHTML)).not.toContain(SECRET);
  await check(page, "installed", "plugins-note");

  // Disable: no sign-in slot, so the switch turns it off without a confirm; a reload reads the same from the server.
  await row.getByTestId("plugins-switch").press("Space");
  await expect(row.getByTestId("plugins-disable-confirm")).toHaveCount(0);
  await expect(row.getByTestId("plugins-switch")).not.toBeChecked();
  await expect(row.getByTestId("plugins-state")).toHaveAttribute("data-state", "off");
  await page.reload();
  await expect(row.getByTestId("plugins-state")).toHaveAttribute("data-state", "off");
  await check(page, "disabled");

  // Remove: the owner's DELETE, then the row is gone from the list the server sends.
  const del = await owner.request.delete(`/api/plugins/${id}`, { headers: { [CSRF]: owner.csrf } });
  expect(del.status(), await del.text()).toBeLessThan(300);
  await page.reload();
  await expect(block.getByTestId("plugins-loading")).toHaveCount(0);
  await expect(row).toHaveCount(0);
  const list = await owner.request.get("/api/plugins");
  expect(((await list.json()) as { plugins: { id: string }[] }).plugins.map((p) => p.id)).not.toContain(id);
  await check(page, "removed");
});
