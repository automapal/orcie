import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page, type Route } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #1440 step 3 slice 1 [automapal-orcie-fe-3]: Settings → Plugins, the installed plugins list (docs/design/plugins-settings-ui.md
// §1, §2, §9), by keyboard, in English and 简体中文, at 1280 and 390. The §8 plugin routes are fed from here (the test server
// has none yet), and the session says two-step sign-in is set up. Space on a switch turns a plugin on; the switch keeps focus
// while the call runs; turning off a plugin people sign in with only asks first, with focus on Cancel and Escape closing it;
// Start again on a failing plugin starts it, and the next read shows it running. If ORCIE_AXE names an axe.min.js file, each
// step must also have 0 axe violations (WCAG 2.2 AA plus best practice).
test.use({ bypassCSP: true });
const AXE = process.env.ORCIE_AXE && existsSync(process.env.ORCIE_AXE) ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
async function axeClean(page: Page, label: string) {
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
    const r = await w.axe.run({ exclude: [['[data-testid="open-needs"]']] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  });
  expect(v, label).toEqual([]);
}
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

type Row = { id: string; name: string; version: string; author: string; badge: string; state: string; signInOnly: number; exitCode?: number; grants: object; slots: string[] };
const row = (id: string, name: string, state: string, over: Partial<Row> = {}): Row =>
  ({ id, name, version: "1.2.0", author: "Example", badge: "verified", state, signInOnly: 0, grants: { ports: {}, net: [], secrets: [], people: [] }, slots: [], ...over });

async function mockPlugins(page: Page) {
  const state = {
    plugins: [row("okta", "Okta sign-in", "running", { signInOnly: 2 }), row("ntfy", "ntfy", "off", { badge: "unsigned" }), row("crashy", "Crashy", "failing", { exitCode: 137 })],
    calls: [] as string[],
  };
  await page.route(/\/api\/session$/, async (r: Route) => {
    const res = await r.fetch();
    await r.fulfill({ response: res, json: { ...(await res.json()), secondFactorEnrolled: true } });
  });
  await page.route(/\/api\/plugins$/, (r) => r.fulfill({ json: { docker: true, plugins: state.plugins } }));
  await page.route(/\/api\/plugins\/[^/]+\/(enable|disable)$/, async (r) => {
    const [, id, verb] = /\/api\/plugins\/([^/]+)\/(enable|disable)$/.exec(new URL(r.request().url()).pathname)!;
    state.calls.push(`${verb} ${id}`);
    await new Promise((res) => setTimeout(res, 600));
    const p = state.plugins.find((x) => x.id === id)!;
    // A start "finishes" on the next read: the server says starting now, running after.
    p.state = verb === "enable" ? "starting" : "off";
    const answer = { ...p };
    if (verb === "enable") p.state = "running";
    return r.fulfill({ json: answer });
  });
  return state;
}

for (const loc of ["en", "zh-CN"] as const) for (const [width, height] of [[1280, 800], [390, 844]] as const) {
  test(`Settings → Plugins list by keyboard in ${loc} at ${width}`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.addInitScript((l) => { try { localStorage.setItem("orcie.locale", l); } catch { /* none */ } }, loc);
    await page.setViewportSize({ width, height });
    const state = await mockPlugins(page);
    await page.goto("/settings/connectors");
    const rowOf = (id: string) => page.locator(`[data-testid="plugins-row"][data-plugin="${id}"]`);
    const stateOf = (id: string) => rowOf(id).getByTestId("plugins-state");
    await expect(page.getByTestId("plugins-row")).toHaveCount(3);
    await expect(stateOf("okta")).toHaveAttribute("data-state", "running");
    await expect(page.getByTestId("plugins-needs2fa")).toHaveCount(0);
    await axeClean(page, "list");
    expect(await sideways(page), "list").toBe(0);

    // Space on ntfy's switch: it moves at once, says Starting, keeps focus while busy; a second Space is dropped.
    const ntfy = rowOf("ntfy").getByTestId("plugins-switch");
    await ntfy.focus();
    await page.keyboard.press("Space");
    await expect(ntfy).toBeChecked();
    await expect(ntfy).toHaveAttribute("aria-disabled", "true");
    await expect(stateOf("ntfy")).toHaveAttribute("data-state", "starting");
    await expect(ntfy).toBeFocused();
    await page.keyboard.press("Space");
    await expect(ntfy).not.toHaveAttribute("aria-disabled", "true");
    await expect(ntfy).toBeChecked();
    await expect(ntfy).toBeFocused();
    expect(state.calls).toEqual(["enable ntfy"]);

    // Okta: two people sign in with it only, so turning it off asks; focus on Cancel; Escape closes with focus back.
    const okta = rowOf("okta").getByTestId("plugins-switch");
    await okta.focus();
    await page.keyboard.press("Space");
    const card = rowOf("okta").getByTestId("plugins-disable-confirm");
    await expect(card).toBeVisible();
    await expect(card).toContainText("2");
    await expect(rowOf("okta").getByTestId("plugins-disable-no")).toBeFocused();
    await expect(okta).toBeChecked();
    await axeClean(page, "confirm");
    expect(await sideways(page), "confirm").toBe(0);
    await page.keyboard.press("Escape");
    await expect(card).toHaveCount(0);
    await expect(okta).toBeFocused();
    expect(state.calls).toEqual(["enable ntfy"]);
    // Again, and Turn off: it's off, and focus is back on its switch.
    await page.keyboard.press("Space");
    await expect(rowOf("okta").getByTestId("plugins-disable-no")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(rowOf("okta").getByTestId("plugins-disable-yes")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(stateOf("okta")).toHaveAttribute("data-state", "off");
    await expect(okta).not.toBeChecked();
    await expect(okta).toBeFocused();
    expect(state.calls).toEqual(["enable ntfy", "disable okta"]);

    // Crashy is failing: Start again starts it (Starting, focus to its switch), and the next read (5 s) shows it running.
    await expect(stateOf("crashy")).toHaveAttribute("data-state", "failing");
    await expect(stateOf("crashy")).toContainText("137");
    await rowOf("crashy").getByTestId("plugins-restart").focus();
    await page.keyboard.press("Enter");
    await expect(stateOf("crashy")).toHaveAttribute("data-state", "starting");
    await expect(rowOf("crashy").getByTestId("plugins-restart")).toHaveCount(0);
    await expect(rowOf("crashy").getByTestId("plugins-switch")).toBeFocused();
    await expect(rowOf("crashy").getByTestId("plugins-switch")).toBeChecked();
    expect(state.calls).toEqual(["enable ntfy", "disable okta", "enable crashy"]);
    await expect(stateOf("crashy")).toHaveAttribute("data-state", "running", { timeout: 8000 });
    await expect(page.getByTestId("plugins-live")).not.toBeEmpty();
    await axeClean(page, "after");
    expect(await sideways(page), "after").toBe(0);
  });
}
