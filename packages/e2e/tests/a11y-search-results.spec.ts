import { expect, test, type Page } from "@playwright/test";
import { ECHO_DM, signInAsOwner } from "./helpers";

// [automapal-orcie-fe] Search results a11y, en and zh-CN at 390 and 1280. Choosing a message hit from Ctrl+K with the
// keyboard puts focus on that message (marked, in view); before, focus fell to <body> at 390 and went back to the sidebar
// search field at 1280. A hit in a thread focuses the thread's heading; Esc closes the thread and focus goes back to the
// post's thread button; Esc in the switcher closes it with focus back where it was. No sideways scroll at 390.
// axe-core 4.x (wcag2a/aa, 21a/aa, 22aa, best-practice) was run by hand on 3ef0855a on the switcher with hits, the
// message list after landing, the thread panel, and the filtered / no-match sidebar: no violations in any of the 4 runs.
const focused = (page: Page) => page.evaluate(() => {
  const el = document.activeElement as HTMLElement | null;
  if (!el || el === document.body) return "body";
  const seq = el.getAttribute("data-seq");
  return `${el.getAttribute("data-testid") ?? el.tagName.toLowerCase()}${seq ? `#${seq}` : ""}${el.hasAttribute("data-highlighted") ? "!" : ""}`;
});
async function choose(page: Page, word: string) {
  await page.keyboard.press("Control+k");
  await expect(page.getByTestId("quick-switch")).toBeVisible();
  await page.getByTestId("quick-switch-input").fill(word);
  const hit = page.getByTestId("quick-switch-option").filter({ hasText: word }).first();
  await expect(hit).toBeVisible({ timeout: 10_000 });
  for (let i = 0; i < 10 && (await hit.getAttribute("aria-selected")) !== "true"; i++) await page.keyboard.press("ArrowDown");
  await expect(hit).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("quick-switch")).toHaveCount(0);
}

for (const locale of ["en", "zh-CN"] as const) for (const width of [390, 1280]) {
  test(`search results: focus and Esc, ${locale} at ${width}`, async ({ page }) => {
    test.setTimeout(120_000);
    await signInAsOwner(page.request);
    await page.setViewportSize({ width, height: 844 });
    if (locale === "zh-CN") await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
    await page.goto(`/c/${ECHO_DM}`);
    const word = `needle${Date.now()}`;
    const word2 = `thready${Date.now()}`;
    await page.getByTestId("composer-input").fill(`remember the ${word} please`);
    await page.getByTestId("composer-send").click();
    await expect(page.getByTestId("message-list")).toContainText(`echo: remember the ${word}`, { timeout: 10_000 });
    const mine = page.getByTestId("message").filter({ hasText: `remember the ${word}` }).first();
    await mine.hover();
    await mine.getByTestId("open-thread").click();
    await page.getByTestId("thread-composer-input").fill(`in thread ${word2}`);
    await page.getByTestId("thread-composer-send").click();
    await expect(page.getByTestId("thread-panel")).toContainText(word2);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("thread-panel")).toHaveCount(0);

    if (width > 640) {
      await page.goto("/");
      await page.getByTestId("sidebar-search").fill("zzzznothing");
      await expect(page.getByTestId("sidebar-search-status")).toHaveText(locale === "en" ? "No matches" : "没有匹配项");
      await page.getByTestId("sidebar-search").fill("");
    } else await page.goto("/");
    await expect(page.locator("#root > *").first()).toBeVisible();

    // A message hit from another page: focus on the message itself.
    await choose(page, word);
    await expect(page).toHaveURL(new RegExp(`/c/${ECHO_DM}`));
    await expect.poll(() => focused(page)).toMatch(/^message#\d+!$/);
    const hl = page.locator("[data-highlighted]");
    await expect(hl).toContainText(word);
    await expect(hl).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

    // A thread hit: the thread's heading; Esc closes it and focus goes back to the post's thread button.
    await choose(page, word2);
    await expect(page.getByTestId("thread-panel")).toBeVisible({ timeout: 10_000 });
    await expect.poll(() => focused(page)).toBe("thread-heading");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("thread-panel")).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("open-thread");

    // The same message again while its conversation is open: focus goes to it again.
    await page.getByTestId("composer-input").focus();
    await choose(page, word);
    await expect.poll(() => focused(page)).toMatch(/^message#\d+!$/);

    // Esc in the switcher with hits shown: closed, focus back on the composer.
    await page.getByTestId("composer-input").focus();
    await page.keyboard.press("Control+k");
    await page.getByTestId("quick-switch-input").fill(word);
    await expect(page.getByTestId("quick-switch-option").filter({ hasText: word }).first()).toBeVisible({ timeout: 10_000 });
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("quick-switch")).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("composer-input");
  });
}
