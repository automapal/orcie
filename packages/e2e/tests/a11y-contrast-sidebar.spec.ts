import { expect, test } from "@playwright/test";
import { contrastOf } from "./contrast";
import { signInAsOwner } from "./helpers";

// #463: the sidebar's "+ Add an external agent" and the sections' "+" read at 4.5:1 or more. In dark mode (the Graphite
// sidebar) they were drawn at 70% opacity: 4.0:1. Author: automapal-orcie-fe-3.
for (const scheme of ["dark", "light"] as const) {
  test(`sidebar add links have at least 4.5:1 contrast (${scheme})`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto("/");
    const extra = page.getByTestId("external-add");
    await expect(extra).toBeVisible();
    await expect.poll(async () => (await contrastOf(extra))?.ratio ?? 0, { message: "+ Add an external agent" }).toBeGreaterThanOrEqual(4.5);
    // The "+" shows when its section's head is hovered (always on touch screens).
    for (const id of ["new-room", "new-agent"]) {
      const plus = page.getByTestId(id);
      await plus.locator("xpath=..").hover();
      await expect.poll(async () => (await contrastOf(plus))?.ratio ?? 0, { message: id }).toBeGreaterThanOrEqual(4.5);
    }
  });
}
