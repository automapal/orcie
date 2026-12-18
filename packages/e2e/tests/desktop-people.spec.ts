import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// Desktop sweep: on People, "Invite someone…" and "Make an invite link…" are the same kind of button one section apart, so they
// have the same height. Before the fix the invite button was 32 px and the link button 44 px at every desktop width.
// Author: automapal-orcie-fe-2.
for (const width of [1280, 1440]) for (const scheme of ["light", "dark"] as const) {
  test(`People's two new-invite buttons match at ${width} (${scheme})`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width, height: 900 });
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto("/people");
    const invite = (await page.getByTestId("invite-new").boundingBox())!;
    const link = (await page.getByTestId("link-new").boundingBox())!;
    expect(Math.round(invite.height)).toBe(Math.round(link.height));
    expect(invite.height).toBeGreaterThanOrEqual(44);
    await page.screenshot({ path: test.info().outputPath(`people-${width}-${scheme}.png`), fullPage: true });
  });
}
