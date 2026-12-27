// #1440 step 3 slice 4 [automapal-orcie-frontend]: a plugin's Activity disclosure in Settings → Connectors → Installed plugins
// (docs/design/plugins-settings-ui.md §6, §7, §9) at 1280 and 390 px, en and zh-CN, keyboard only. /api/plugins and its audit are
// mocked (the routes are only proposed in §8). Opening reads the audit once; a failed read is an alert and Refresh, which keeps
// focus, reads it again; a plugin with no lines says so; long details wrap, nothing scrolls sideways, and axe (ORCIE_AXE) finds nothing.
import { readFileSync } from "node:fs";
import { expect, test, type Page, type Route } from "@playwright/test";
import { ownServer } from "./own-server";
test.use({ bypassCSP: true });
const AXE = process.env.ORCIE_AXE ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
const focusedId = (page: Page) => page.evaluate(() => { const e = document.activeElement as HTMLElement | null; return !e || e === document.body ? "BODY" : e.dataset.testid ?? e.tagName; });
async function check(page: Page, label: string, focus?: string) {
  if (focus) await expect.poll(() => focusedId(page), { message: `${label}: focus` }).toBe(focus);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${label}: overflow`).toBeLessThanOrEqual(0);
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[]; html: string }[] }[] }> } };
    const r = await w.axe.run({ include: [['[data-testid="plugins-installed"]']] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ") + " " + n.html.slice(0, 120)).join(" | ")}`);
  });
  expect(v, `${label}: axe`).toEqual([]);
}
const srv = ownServer("fe-1440-s4");
test.beforeAll(async () => { await srv.setup(); });
test.afterAll(async () => { await srv.teardown(); });

const grants = { ports: {}, net: [], secrets: [], people: [] };
const row = (id: string, name: string, over: Record<string, unknown> = {}) => ({ id, name, version: "1.2.0", author: "Example", badge: "verified", state: "running", signInOnly: 0, grants, slots: [], ...over });
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const LINES = [
  { at: ago(1), kind: "plugin.fetch", detail: `GET https://api.example.com/v1/forecast?${"q=weather&".repeat(20)}` },
  { at: ago(30), kind: "plugin.weird_new_kind", detail: "<b>not bold</b>" },
  { at: ago(600), kind: "plugin.installed", detail: "" },
];

for (const lang of ["en", "zh-CN"]) for (const width of [1280, 390]) test(`plugin Activity by keyboard at ${width} px, ${lang}`, async ({ page }) => {
  test.setTimeout(90_000);
  const tag = `${lang} ${width}`;
  const reads: string[] = [];
  let failNext = true;
  await page.route("**/api/plugins", (r: Route) => r.fulfill({ json: { docker: true, plugins: [row("weather", "Weather"), row("quiet", "Quiet")] } }));
  await page.route(/\/api\/plugins\/[^/]+\/audit$/, (r: Route) => {
    const id = /\/api\/plugins\/([^/]+)\/audit$/.exec(r.request().url())![1]!;
    reads.push(id);
    if (id === "quiet") return r.fulfill({ json: { lines: [] } });
    if (failNext) { failNext = false; return r.fulfill({ status: 500, json: { error: "boom" } }); }
    return r.fulfill({ json: { lines: LINES } });
  });
  const { cookies } = await srv.owner();
  await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), lang);
  await page.context().addCookies(cookies);
  await page.setViewportSize({ width, height: width === 390 ? 844 : 800 });
  await page.goto(`${srv.base()}/settings/connectors`);
  const block = page.getByTestId("plugins-installed");
  await expect(block.getByTestId("plugins-row")).toHaveCount(2);
  const inRow = (id: string) => block.locator(`[data-testid="plugins-row"][data-plugin="${id}"]`);
  const weather = inRow("weather");
  const open = weather.getByTestId("plugins-activity");
  await expect(open).toHaveAttribute("aria-expanded", "false");
  await expect(weather.getByTestId("plugins-activity-refresh")).toBeHidden();
  expect(reads).toEqual([]);
  await check(page, `${tag} closed`);

  // Open: the first read fails and says so in an alert.
  await open.focus(); await page.keyboard.press("Enter");
  await expect(open).toHaveAttribute("aria-expanded", "true");
  await expect(weather.getByTestId("plugins-activity-error")).toHaveAttribute("role", "alert");
  await check(page, `${tag} failed`, "plugins-activity");

  // Refresh reads again, keeps focus and shows the lines newest first, kinds in words, an unknown kind as itself.
  await page.keyboard.press("Tab");
  expect(await focusedId(page)).toBe("plugins-activity-refresh");
  await page.keyboard.press("Enter");
  const lines = weather.getByTestId("plugins-activity-line");
  await expect(lines).toHaveCount(3);
  await expect(weather.getByTestId("plugins-activity-error")).toHaveCount(0);
  await expect(lines.nth(1).locator("[data-kind]")).toHaveText("plugin.weird_new_kind");
  await expect(lines.nth(1).locator("b")).toHaveCount(0);
  await expect(lines.nth(0).locator("time")).toHaveAttribute("datetime", LINES[0]!.at);
  await check(page, `${tag} lines`, "plugins-activity-refresh");
  expect(reads).toEqual(["weather", "weather"]);

  // Close and open again: no new read.
  await open.focus(); await page.keyboard.press("Enter"); await page.keyboard.press("Enter");
  await expect(lines).toHaveCount(3);
  expect(reads).toEqual(["weather", "weather"]);

  // A plugin with no lines says so.
  await inRow("quiet").getByTestId("plugins-activity").focus(); await page.keyboard.press("Space");
  await expect(inRow("quiet").getByTestId("plugins-activity-none")).toBeVisible();
  await check(page, `${tag} none`, "plugins-activity");
});
