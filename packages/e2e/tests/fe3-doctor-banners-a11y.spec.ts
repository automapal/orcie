import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #298 [automapal-orcie-fe-3]: Doctor (Home and Settings), the drain banner and the update notice, at 1280 and 390, in English and
// 简体中文, by keyboard. /api/doctor, /api/drain and /api/update are answered by route mocks (a long `command` from /api/update must not stretch the page; shapes as doctor-ui, drain-banner
// and d121-update-notice-ui). If ORCIE_AXE names an axe.min.js file, each step is also checked with axe (WCAG 2.2 AA plus best
// practice) and must have 0 violations.
test.use({ bypassCSP: true });
const AXE = process.env.ORCIE_AXE && existsSync(process.env.ORCIE_AXE) ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
async function axeClean(page: Page, label: string) {
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
    const r = await w.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  });
  expect(v, label).toEqual([]);
}
const focused = (page: Page) => page.evaluate(() => { const e = document.activeElement as HTMLElement | null; return e?.dataset.testid ?? e?.tagName.toLowerCase(); });
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

const CHECKS = [
  { id: "server", name: "Server", level: "ok", detail: "running" },
  { id: "providers", name: "AI providers", level: "fail", detail: "no provider signed in", fix: "Sign in to Claude, or run `orcie provider signin claude`.", action: "providers" },
  { id: "agents", name: "Agents", level: "warn", detail: "1 agent stopped", fix: "Restart it.", action: "restart-agents", agentIds: ["a_nobody"] },
];
const LONG = "npm install --global @orcie/orcie@0.1.46 --registry=https://registry.npmjs.org/ && orcie restart --wait-for-running-turns";

for (const [width, height] of [[1280, 800], [390, 844]] as const) for (const locale of ["en", "zh-CN"] as const) {
  const setup = async (page: Page) => {
    await page.setViewportSize({ width, height });
    await signInAsOwner(page.request);
    await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), locale);
  };

  test(`Doctor by keyboard (${width}, ${locale})`, async ({ page }) => {
    await setup(page);
    let fixed = false;
    await page.route("**/api/doctor", (r) => r.fulfill({ json: { checks: fixed ? CHECKS.map((c) => ({ ...c, level: "ok" })) : CHECKS } }));
    await page.route("**/api/agents/*/restart", (r) => r.fulfill({ status: 500, json: { code: "internal" } }));

    // Settings: Run again keeps focus; a restart that fails puts focus on the note that says so.
    await page.goto("/settings/system");
    const sec = page.getByTestId("doctor-section");
    await expect(sec.getByTestId("doctor-problems")).toBeVisible();
    await expect(sec.getByTestId("doctor-summary")).toHaveAttribute("role", "status");
    await axeClean(page, "doctor settings");
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await sec.getByTestId("doctor-run").focus();
    await page.keyboard.press("Enter");
    await expect(sec.getByTestId("doctor-run")).toBeEnabled();
    await expect.poll(() => focused(page)).toBe("doctor-run");
    await sec.locator('[data-testid="doctor-action"][data-action="restart-agents"]').focus();
    await page.keyboard.press("Enter");
    await expect(sec.getByTestId("doctor-note")).toBeVisible();
    await expect.poll(() => focused(page)).toBe("doctor-note");
    await axeClean(page, "doctor settings note");

    // Home: Check again while still wrong keeps focus; once all is well the banner goes and focus moves to the checklist.
    await page.goto("/");
    if (width === 390) await page.getByTestId("gs-phone").click();
    const home = page.getByTestId("doctor-home");
    await expect(home).toBeVisible();
    await axeClean(page, "doctor home");
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await home.getByTestId("doctor-home-run").focus();
    await page.keyboard.press("Enter");
    await expect(home.getByTestId("doctor-home-run")).toBeEnabled(); // focus may sit on it while it is still disabled
    await expect.poll(() => focused(page)).toBe("doctor-home-run");
    fixed = true;
    await page.keyboard.press("Enter");
    await expect(home).toHaveCount(0);
    await expect.poll(() => focused(page)).toMatch(/^gs-(title|phone)$/);
  });

  test(`drain banner by keyboard (${width}, ${locale})`, async ({ page }) => {
    await setup(page);
    let draining = true; let refuse = true;
    await page.route("**/api/session", async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const res = await route.fetch();
      const body = await res.json() as { features?: Record<string, unknown> };
      return route.fulfill({ response: res, json: { ...body, features: { ...(body.features ?? {}), drain: true } } });
    });
    await page.route("**/api/drain**", (route) => {
      const req = route.request(); const path = new URL(req.url()).pathname;
      if (path === "/api/drain" && req.method() === "GET") return route.fulfill({ json: { draining, running: draining ? [{ agentId: "a_echo", name: "Echo" }, { agentId: "a_ada", name: "Ada Lovelace-Byron" }] : [] } });
      if (path === "/api/drain/skip" && req.method() === "POST") {
        if (refuse) { refuse = false; return route.fulfill({ status: 500, json: { code: "internal" } }); }
        draining = false;
        return route.fulfill({ json: { draining: false, running: [] } });
      }
      return route.fallback();
    });
    await page.goto("/");
    const id = width <= 640 ? "drain-banner-phone" : "drain-banner";
    const banner = page.getByTestId(id);
    await expect(banner).toBeVisible();
    await expect(banner.getByRole("status")).not.toContainText(await page.getByTestId(`${id}-skip`).innerText());
    await axeClean(page, "drain");
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await page.getByTestId(`${id}-skip`).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId(`${id}-error`)).toBeVisible();
    await expect.poll(() => focused(page)).toBe(`${id}-skip`);
    await axeClean(page, "drain error");
    await page.keyboard.press("Enter");
    await expect(banner).toHaveCount(0);
    await expect.poll(() => focused(page)).not.toBe("body");
  });

  test(`update notice (${width}, ${locale})`, async ({ page }) => {
    await setup(page);
    await page.route("**/api/update", (r) => r.fulfill({ json: { checked: true, current: "0.1.45", latest: "0.1.46", available: true, command: LONG, checkedAt: "2026-12-15T10:00:00.000Z" } }));
    for (const [path, id] of [["/settings/system", "settings-update"], ["/needs", "update-notice"]] as const) {
      await page.goto(path);
      const n = page.getByTestId(id);
      await expect(n).toHaveAttribute("role", "status");
      await expect(page.getByTestId(`${id}-command`)).toHaveText("orcie update"); // the app shows its own command, not the API's
      const b = (await n.boundingBox())!;
      expect(b.x + b.width, id).toBeLessThanOrEqual(width);
      expect(await overflow(page), id).toBeLessThanOrEqual(0);
      await axeClean(page, id);
    }
  });
}
