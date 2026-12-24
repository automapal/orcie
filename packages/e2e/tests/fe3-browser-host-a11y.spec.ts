import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #298 Next 1 [automapal-orcie-fe-3]: Settings → Browser and Settings → Safety → Host agents, at 1280 and 390, in English and
// 简体中文, by keyboard. /api/browser/download-cap and /api/safety/host-agents are answered by route mocks, so nothing on the
// shared server changes. If ORCIE_AXE names an axe.min.js file, each step is also checked with axe (WCAG 2.2 AA plus best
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

for (const [width, height] of [[1280, 800], [390, 844]] as const) for (const locale of ["en", "zh-CN"] as const) {
  const setup = async (page: Page) => {
    await page.setViewportSize({ width, height });
    await signInAsOwner(page.request);
    await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), locale);
  };

  test(`Browser download cap by keyboard (${width}, ${locale})`, async ({ page }) => {
    await setup(page);
    let maxMb = 100;
    await page.route("**/api/browser/download-cap", async (r) => {
      if (r.request().method() === "PUT") {
        await new Promise((ok) => setTimeout(ok, 300)); // long enough to see the field while it saves
        maxMb = (r.request().postDataJSON() as { maxMb: number }).maxMb;
      }
      return r.fulfill({ json: { maxMb, limitMb: 10240 } });
    });
    await page.goto("/settings/browser");
    const input = page.getByTestId("browser-cap");
    await expect(input).toHaveValue("100");
    await axeClean(page, "browser");
    expect(await overflow(page)).toBeLessThanOrEqual(0);

    // Out of range: refused on the page, the field is invalid and described by the error, focus stays in it.
    await input.focus();
    await input.fill("99999");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("browser-cap-note")).toHaveAttribute("role", "alert");
    await expect(input).toHaveAttribute("aria-invalid", "true");
    await expect(input).toHaveAttribute("aria-describedby", /browser-cap-note/);
    await expect.poll(() => focused(page)).toBe("browser-cap");
    await axeClean(page, "browser invalid");

    // Enter in the field: it is read-only while saving, never disabled, so focus never leaves it.
    await input.fill("2048");
    await expect(input).not.toHaveAttribute("aria-invalid");
    await page.keyboard.press("Enter");
    await expect(input).toHaveAttribute("readonly", "");
    expect(await focused(page)).toBe("browser-cap");
    await expect(page.getByTestId("browser-cap-note")).toHaveAttribute("role", "status");
    await expect(input).not.toHaveAttribute("readonly");
    await expect.poll(() => focused(page)).toBe("browser-cap");

    // Save from the keyboard: Save turns disabled (nothing changed now), and focus goes back to the field.
    await input.fill("300");
    await page.getByTestId("browser-cap-save").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("browser-cap-note")).toHaveAttribute("role", "status");
    await expect(page.getByTestId("browser-cap-save")).toBeDisabled();
    await expect.poll(() => focused(page)).toBe("browser-cap");
    await axeClean(page, "browser saved");
    expect(await overflow(page)).toBeLessThanOrEqual(0);
  });

  test(`Host agents confirm by keyboard (${width}, ${locale})`, async ({ page }) => {
    await setup(page);
    let on = false;
    await page.route("**/api/safety/host-agents", async (r) => {
      if (r.request().method() === "PUT") on = (r.request().postDataJSON() as { on: boolean }).on;
      return r.fulfill({ json: on ? { on, since: "2026-12-13T20:00:00Z" } : { on } });
    });
    await page.goto("/settings/safety");
    const sw = page.getByTestId("host-agents-switch");
    await expect(sw).not.toBeChecked();
    await axeClean(page, "host");

    // Space opens the confirm; its alert is the warning only; Escape is Cancel and gives focus back.
    await sw.focus();
    await page.keyboard.press("Space");
    const confirm = page.getByTestId("host-agents-confirm");
    await expect(confirm).toBeVisible();
    await expect(confirm.getByRole("alert")).toHaveCount(1);
    await expect(confirm.getByRole("alert").getByRole("button")).toHaveCount(0);
    await axeClean(page, "host confirm");
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await page.getByTestId("host-agents-confirm-yes").focus();
    await page.keyboard.press("Escape");
    await expect(confirm).toHaveCount(0);
    await expect(sw).toBeFocused();
    await expect(sw).not.toBeChecked();
    expect(on).toBe(false);

    // Turn on from the keyboard; focus is back on the switch. Off again, so the next test starts the same.
    await page.keyboard.press("Space");
    await page.getByTestId("host-agents-confirm-yes").focus();
    await page.keyboard.press("Enter");
    await expect(confirm).toHaveCount(0);
    await expect(sw).toBeChecked();
    await expect(sw).toBeFocused();
    await axeClean(page, "host on");
    await page.keyboard.press("Space");
    await expect(sw).not.toBeChecked();
  });
}
