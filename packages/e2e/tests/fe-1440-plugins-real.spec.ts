// #1440 [automapal-orcie-frontend]: the first half of the plugin lifecycle on the real server routes, nothing mocked
// (docs/design/plugins-settings-ui.md §8): an empty list, install the test package (plugin-package.ts) through Settings → Connectors,
// approve it with its secret and the unsigned tick, then turn it off with the switch. Settings, Update and Remove are fe-3's
// fe3-1440-plugins-manage-real.spec.ts, which starts from plugins installed over the API, so this spec covers what that one skips.
// The e2e server has no plugin host, so turning a plugin on only stores the state. Each step is checked in the page and on the
// server (GET /api/plugins). At 1280 px in English and 390 px in 简体中文; with ORCIE_AXE set, axe checks the plugins block each step.
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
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
for (const [lang, width] of [["en", 1280], ["zh-CN", 390]] as const) test(`plugin list, install, approve, disable on the real routes at ${width} px, ${lang}`, async ({ page }) => {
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
  const listed = await owner.request.get("/api/plugins");
  const text = await listed.text();
  expect(text).not.toContain(SECRET);
  const got = (JSON.parse(text) as { plugins: { id: string; state: string; slots: { name: string; set: boolean }[] }[] }).plugins.find((p) => p.id === id);
  expect(got?.state).toBe("starting");
  expect(got?.slots).toEqual([expect.objectContaining({ name: "ECHO_TOKEN", set: true })]);
  await check(page, "installed", "plugins-note");

  // Disable: no sign-in slot, so the switch turns it off without a confirm; a reload reads the same from the server.
  await row.getByTestId("plugins-switch").press("Space");
  await expect(row.getByTestId("plugins-disable-confirm")).toHaveCount(0);
  await expect(row.getByTestId("plugins-switch")).not.toBeChecked();
  await expect(row.getByTestId("plugins-state")).toHaveAttribute("data-state", "off");
  await page.reload();
  await expect(row.getByTestId("plugins-state")).toHaveAttribute("data-state", "off");
  await check(page, "disabled");

  const on = ((await (await owner.request.get("/api/plugins")).json()) as { plugins: { id: string; state: string }[] }).plugins.find((p) => p.id === id);
  expect(on?.state).toBe("off");
});
