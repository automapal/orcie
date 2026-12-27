import { expect, test } from "@playwright/test";
import { contrastOf } from "./contrast";
import { signInAsOwner } from "./helpers";

// #463: status colours read at 4.5:1 or more in both themes. In dark mode Settings' green "All checks passed" was 3.5:1 and the
// doctor's ✓ mark 2.4:1 (light-mode colours on a light pill); the amber and red marks the same. Author: automapal-orcie-fe-3.
const CHECKS = [
  { name: "Providers", level: "ok", detail: "fine" },
  { name: "Disk", level: "warn", detail: "low" },
  { name: "Docker", level: "fail", detail: "down" },
];
for (const scheme of ["dark", "light"] as const) {
  test(`status text and doctor marks have at least 4.5:1 contrast (${scheme})`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.emulateMedia({ colorScheme: scheme });
    // The green "All checks passed" line shows only when every check passes, so this run's checks are given rather than
    // read from the test machine: a nearly full disk there failed its Disk check and hid the line. [automapal-orcie-be]
    await page.route("**/api/doctor", (r) => r.fulfill({ json: { checks: CHECKS.filter((c) => c.level === "ok") } }));
    await page.goto("/settings/system");
    const summary = page.getByTestId("doctor-summary");
    await expect(summary).toBeVisible();
    await expect.poll(async () => (await contrastOf(summary))?.ratio ?? 0, { message: "the checks' summary" }).toBeGreaterThanOrEqual(4.5);
    // One check of each level, so each mark is measured.
    await page.route("**/api/doctor", (r) => r.fulfill({ json: { checks: CHECKS } }));
    await page.reload();
    await page.locator("details.doctor-passed > summary").click(); // passed checks are folded away
    for (const level of ["ok", "warn", "fail"]) {
      const mark = page.locator(`[data-testid=doctor-check][data-level=${level}] .doctor-mark`);
      await expect(mark).toBeVisible();
      await expect.poll(async () => (await contrastOf(mark))?.ratio ?? 0, { message: `the ${level} mark` }).toBeGreaterThanOrEqual(4.5);
    }
  });
}
