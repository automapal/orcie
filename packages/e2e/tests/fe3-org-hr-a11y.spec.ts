import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { CSRF, signInAsOwner } from "./helpers";

// Org chart + HR (hire form) a11y [automapal-orcie-fe-3]: at 1280 and 390, in English and 简体中文, by keyboard.
// The repo has no axe-core. If ORCIE_AXE names an axe.min.js file, each step is also checked with axe (WCAG 2.2 AA plus best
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
const tag = Math.random().toString(36).slice(2, 7);

let lead = "";
let report = "";
test.beforeAll(async ({ request }) => {
  const s = await signInAsOwner(request);
  const headers = { [CSRF]: s.csrfToken };
  const mk = async (name: string) => ((await (await request.post("/api/agents", { data: { name, providerId: "fake" }, headers })).json()) as { id: string }).id;
  lead = await mk(`org-lead-${tag}`);
  report = await mk(`org-report-${tag}`);
  const r = await request.patch(`/api/agents/${report}`, { data: { org: { manager: lead, team: `Docs ${tag}`, responsibilities: "writes the release notes and keeps the changelog tidy" } }, headers });
  expect(r.ok(), await r.text()).toBe(true);
});

for (const [width, height] of [[1280, 800], [390, 844]] as const) for (const locale of ["en", "zh-CN"] as const) {
  test(`org chart (${width}, ${locale})`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await signInAsOwner(page.request);
    await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), locale);
    await page.goto("/org");
    await expect(page.locator(`[data-testid="org-node"][data-id="${report}"]`)).toBeVisible();
    await expect(page.getByTestId("org-page-title")).toBeFocused();
    await axeClean(page, "org");
    expect(await overflow(page)).toBeLessThanOrEqual(0);

    // Edit by keyboard: the dialog opens on its first field, Escape closes it onto the Edit button that opened it.
    const edit = page.locator(`[data-testid="org-node"][data-id="${report}"]`).locator("xpath=..").getByTestId("org-edit");
    await edit.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("org-manager")).toBeFocused();
    await axeClean(page, "org edit");
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("org-form")).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("org-edit");
  });

  test(`hire form (${width}, ${locale})`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await signInAsOwner(page.request);
    await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), locale);
    await page.goto("/");
    await page.getByTestId("hire-top").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("hire-name")).toBeFocused();
    await axeClean(page, "hire");
    expect(await overflow(page)).toBeLessThanOrEqual(0);
  });
}
