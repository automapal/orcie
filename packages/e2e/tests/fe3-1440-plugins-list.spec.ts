// #1440 step 3 slice 1 [automapal-orcie-fe-3]: Settings → Connectors, the installed plugins block (docs/design/plugins-settings-ui.md
// §1, §2, §9) at 1280 and 390 px, en and zh-CN, keyboard only. /api/plugins is mocked: the routes are only proposed in §8. The
// switch moves at once and says a failure, the sign-in-only confirm opens on Cancel and Escape closes it onto the switch, a
// failing plugin's Start again starts it, the poll says the crash, nothing scrolls sideways, and axe (ORCIE_AXE) finds nothing.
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
const srv = ownServer("fe3-1440");
test.beforeAll(async () => { await srv.setup(); });
test.afterAll(async () => { await srv.teardown(); });

const grants = { ports: {}, net: [], secrets: [], people: [] };
const row = (id: string, name: string, over: Record<string, unknown>) => ({ id, name, version: "1.2.0", author: "Example", badge: "verified", state: "off", signInOnly: 0, grants, slots: [], ...over });

for (const lang of ["en", "zh-CN"]) for (const width of [1280, 390]) test(`installed plugins by keyboard at ${width} px, ${lang}`, async ({ page }) => {
  test.setTimeout(90_000);
  const tag = `${lang} ${width}`;
  const plugins = [
    row("okta", "Okta sign-in", { state: "running", signInOnly: 2 }),
    row("ntfy", "ntfy", { badge: "unsigned" }),
    row("pager", "Pager", { badge: "unverified", state: "failing", exitCode: 137 }),
  ];
  let enables = 0;
  await page.route("**/api/plugins", (r: Route) => r.fulfill({ json: { docker: true, plugins } }));
  await page.route(/\/api\/plugins\/[^/]+\/(enable|disable)$/, (r: Route) => {
    const [, id, verb] = /\/api\/plugins\/([^/]+)\/(enable|disable)$/.exec(r.request().url())!;
    const p = plugins.find((x) => x.id === id)!;
    // The first turn-on fails, so the switch moves back and says so.
    if (verb === "enable" && ++enables === 1) return r.fulfill({ status: 500, json: { error: "boom" } });
    p.state = verb === "enable" ? "starting" : "off";
    return r.fulfill({ json: p });
  });
  const { cookies } = await srv.owner();
  await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), lang);
  await page.context().addCookies(cookies);
  await page.setViewportSize({ width, height: width === 390 ? 844 : 800 });
  await page.goto(`${srv.base()}/settings/connectors`);
  const block = page.getByTestId("plugins-installed");
  await expect(block.getByTestId("plugins-row")).toHaveCount(3);
  await expect(page.locator("html")).toHaveAttribute("lang", lang);
  await check(page, `${tag} list`);
  const sw = (id: string) => block.locator(`[data-testid="plugins-row"][data-plugin="${id}"]`).getByTestId("plugins-switch");
  await expect(block.getByRole("switch")).toHaveCount(3);
  await expect(sw("okta")).toBeChecked();

  // Turn ntfy on: the first call fails, the switch moves back and the alert is tied to it; the second starts it.
  await sw("ntfy").focus(); await page.keyboard.press("Space");
  await expect(page.getByTestId("plugins-note")).toBeVisible();
  await expect(sw("ntfy")).not.toBeChecked();
  await check(page, `${tag} turn on refused`, "plugins-switch");
  const noteId = await page.getByTestId("plugins-note").getAttribute("id");
  expect(await sw("ntfy").getAttribute("aria-describedby")).toContain(noteId);
  await page.keyboard.press("Space");
  await expect(sw("ntfy")).toBeChecked();
  await expect(page.getByTestId("plugins-note")).toHaveCount(0);

  // Okta is the only sign-in for two people: the confirm opens on Cancel, Escape closes it onto the switch, Turn off turns it off.
  await sw("okta").focus(); await page.keyboard.press("Space");
  await expect(page.getByTestId("plugins-disable-confirm")).toBeVisible();
  await check(page, `${tag} confirm`, "plugins-disable-no");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("plugins-disable-confirm")).toHaveCount(0);
  await check(page, `${tag} confirm escape`, "plugins-switch");
  await expect(sw("okta")).toBeChecked();
  await page.keyboard.press("Space");
  await page.getByTestId("plugins-disable-yes").focus(); await page.keyboard.press("Enter");
  await expect(sw("okta")).not.toBeChecked();
  await check(page, `${tag} turned off`, "plugins-switch");

  // Pager is failing: Start again starts it and focus goes on to its switch.
  await block.getByTestId("plugins-restart").focus(); await page.keyboard.press("Enter");
  await expect(block.getByTestId("plugins-restart")).toHaveCount(0);
  await check(page, `${tag} started again`, "plugins-switch");
  expect(await focusedId(page)).toBe("plugins-switch");
  expect(await page.evaluate(() => (document.activeElement as HTMLElement).closest("[data-plugin]")?.getAttribute("data-plugin"))).toBe("pager");

  // The next read says ntfy crashed in the polite live region.
  plugins[1]!.state = "failing";
  await expect(page.getByTestId("plugins-live")).not.toBeEmpty({ timeout: 12_000 });
  await expect(block.getByTestId("plugins-restart")).toHaveCount(1);
  await check(page, `${tag} crash said`);
});
