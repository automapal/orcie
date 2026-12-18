import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// Desktop sweep [automapal-orcie-fe-3]: the chat header's name had a 5ch minimum, so a short name ("HR") was padded to about 48 px
// and its Web tag sat a wide gap away. The tag follows the name's own text by its 8 px margin, at 1280 and 1440, light and dark.
for (const width of [1280, 1440]) for (const scheme of ["light", "dark"] as const) {
  test(`a short agent name has no gap before its tag at ${width} ${scheme}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.emulateMedia({ colorScheme: scheme });
    await signInAsOwner(page.request);
    const agents = ((await (await page.request.get("/api/agents")).json()) as { agents: { role?: string; dmId: string; web?: boolean }[] }).agents;
    const hr = agents.find((a) => a.role === "hr")!;
    test.skip(!hr.web, "HR has no web tag on this server");
    await page.goto(`/c/${hr.dmId}`);
    const tag = page.getByTestId("chat-title").getByTestId("web-tag");
    await expect(tag).toBeVisible();
    const gap = await page.getByTestId("chat-title-name").evaluate((el) => {
      const range = document.createRange(); range.selectNodeContents(el);
      return el.nextElementSibling!.getBoundingClientRect().left - range.getBoundingClientRect().right;
    });
    expect(gap).toBeGreaterThanOrEqual(6);
    expect(gap).toBeLessThanOrEqual(10);
    await page.getByTestId("chat-title").screenshot({ path: test.info().outputPath(`chat-header-${width}-${scheme}.png`) });
  });
}
