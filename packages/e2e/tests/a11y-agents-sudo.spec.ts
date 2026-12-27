import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page, type Route } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

// [automapal-orcie-frontend] Settings → Agents (sudo) by keyboard, at 1280 and 390, in English and 简体中文: axe-clean (when
// ORCIE_AXE names an axe.min.js), focus stays on the switch after a save and after a failed save, the switch is described by its
// token line, and nothing scrolls sideways. The vault is mocked so a code-host token shows; a failed save is mocked too.
test.use({ bypassCSP: true, reducedMotion: "reduce" });
const srv = ownServer("qa-a11y-agents-sudo");
const uniq = () => Math.random().toString(36).slice(2, 8);
const AXE = process.env.ORCIE_AXE && existsSync(process.env.ORCIE_AXE) ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
async function axeClean(page: Page, label: string) {
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (d: Document, o: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
    const r = await w.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  });
  expect(v, label).toEqual([]);
}
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const description = (page: Page, testId: string) => page.getByTestId(testId).evaluate((el) => (el.getAttribute("aria-describedby") ?? "")
  .split(/\s+/).filter(Boolean).map((id) => document.getElementById(id)?.textContent ?? `#${id} missing`).join(" "));

test.describe("Settings → Agents sudo a11y", () => {
  test.describe.configure({ mode: "serial" });
  test.beforeAll(async () => { await srv.setup(); });
  test.afterAll(async () => { await srv.teardown(); });

  for (const [w, h] of [[1280, 800], [390, 844]] as const) for (const zh of [false, true]) {
    test(`sudo switch by keyboard at ${w}${zh ? " in 简体中文" : ""}`, async ({ page }) => {
      const { request, csrf, cookies } = await srv.owner();
      const name = `Su${uniq()}`;
      const made = await request.post("/api/agents", { data: { name, providerId: "fake" }, headers: { [CSRF]: csrf } });
      expect(made.ok(), await made.text()).toBe(true);
      const { id } = (await made.json()) as { id: string };
      await page.context().addCookies(cookies);
      await page.setViewportSize({ width: w, height: h });
      if (zh) await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
      await page.route(/\/api\/vault(\?|$)/, (r: Route) => r.fulfill({ json: { entries: [{ id: "v_tok0000001", service: "orcie push with a long service name", account: "x",
        grantedTo: [id], short: false, createdAt: "", updatedAt: "", kind: "code_host", host: "github.com", access: "write", grantPrefixes: [], excludePrefixes: [] }] } }));
      await page.goto(`${srv.base()}/settings/agents`);
      const sw = page.getByTestId(`sudo-${name}`);
      await expect(sw).toBeChecked();
      await expect(page.getByTestId(`sudo-token-${name}`)).toBeVisible();
      expect(await description(page, `sudo-${name}`)).toBe(await page.getByTestId(`sudo-token-${name}`).textContent());
      await expect(page.getByTestId("sudo-agents")).toHaveAttribute("aria-labelledby", /.+/);
      expect(await overflow(page)).toBe(0);
      await axeClean(page, "loaded");

      // Off and on again by keyboard: the switch keeps focus each time, and the note is a status.
      await sw.focus();
      await page.keyboard.press("Space");
      await expect(page.getByTestId("sudo-note")).toHaveAttribute("role", "status");
      await expect(sw).not.toBeChecked();
      await expect(sw).toBeFocused();
      await axeClean(page, "off");
      await page.keyboard.press("Space");
      await expect(sw).toBeChecked();
      await expect(sw).toBeFocused();
      await expect(page.getByTestId("sudo-note")).toContainText(name);

      // A failed save: the switch stays as it was and keeps focus, the note is an alert.
      await page.route(/\/api\/agents\/[^/]+\/sudo$/, (r: Route) => r.fulfill({ status: 500, json: { error: "internal" } }));
      await page.keyboard.press("Space");
      await expect(page.getByTestId("sudo-note")).toHaveAttribute("role", "alert");
      await expect(sw).toBeChecked();
      await expect(sw).toBeFocused();
      await expect(sw).not.toHaveAttribute("aria-disabled", "true");
      expect(await overflow(page)).toBe(0);
      await axeClean(page, "failed save");
    });
  }
});
