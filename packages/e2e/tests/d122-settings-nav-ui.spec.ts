import { expect, test, type Page } from "@playwright/test";
import { ownServer } from "./own-server";

// D122 part 2 (Author: automapal-frontend-dev): Settings with a left sub-nav at 1280, and on a phone (390) a list of sections
// that each open as their own screen, with Back to the list. Each section has its own address, /settings/<id>.
const noOverflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const srv = ownServer("fe-d122-settings");
test.beforeAll(async () => { await srv.setup(); });
test.afterAll(async () => { await srv.teardown(); });

const SECTIONS = [
  ["account", "settings-section-account"], ["providers", "providers-section"], ["agents", "settings-section-agents"], ["browser", "browser-settings"], ["safety", "safety-section"],
  ["connections", "cloud-section"], ["usage", "usage-section"], ["system", "doctor-section"],
] as const;

test("Settings sub-nav at 1280", async ({ page }) => {
  const { cookies } = await srv.owner();
  await page.context().addCookies(cookies);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${srv.base()}/`);
  await page.getByTestId("open-settings").click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByTestId("settings-nav")).toBeVisible();
  await expect(page.getByTestId("settings-nav-account")).toHaveAttribute("aria-current", "page");
  await expect(page.getByTestId("settings-section-account")).toBeVisible();
  for (const [id, marker] of SECTIONS) {
    await page.getByTestId(`settings-nav-${id}`).click();
    await expect(page).toHaveURL(new RegExp(`/settings/${id}$`));
    await expect(page.getByTestId(`settings-nav-${id}`)).toHaveAttribute("aria-current", "page");
    await expect(page.getByTestId(marker).first()).toBeVisible();
    expect(await noOverflow(page)).toBe(0);
    await page.mouse.move(1270, 790);
    await page.screenshot({ path: test.info().outputPath(`d122-settings-${id}-1280.png`), fullPage: true });
  }
  // One section at a time: Connections isn't on the System screen.
  await expect(page.getByTestId("cloud-section")).toHaveCount(0);
  // Its own address, after a reload too; Back in the browser goes to the section before.
  await page.reload();
  await expect(page.getByTestId("settings-nav-system")).toHaveAttribute("aria-current", "page");
  await page.goBack();
  await expect(page).toHaveURL(/\/settings\/usage$/);
  await expect(page.getByTestId("usage-section")).toBeVisible();
});

test("Settings sections on a phone (390)", async ({ page }) => {
  const { cookies } = await srv.owner();
  await page.context().addCookies(cookies);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${srv.base()}/settings`);
  // The list, with a line under each; no section's content yet.
  await expect(page.getByTestId("settings-nav")).toBeVisible();
  await expect(page.getByTestId("settings-section-account")).toBeHidden();
  for (const [id] of SECTIONS) {
    const b = (await page.getByTestId(`settings-nav-${id}`).boundingBox())!;
    expect(b.height, id).toBeGreaterThanOrEqual(44);
    expect(b.x + b.width, id).toBeLessThanOrEqual(390);
  }
  expect(await noOverflow(page)).toBe(0);
  await page.screenshot({ path: test.info().outputPath("d122-settings-list-390.png"), fullPage: true });
  for (const [id, marker] of SECTIONS) {
    await page.getByTestId(`settings-nav-${id}`).click();
    await expect(page).toHaveURL(new RegExp(`/settings/${id}$`));
    await expect(page.getByTestId("settings-nav")).toBeHidden();
    await expect(page.getByTestId(marker).first()).toBeVisible();
    expect(await noOverflow(page)).toBe(0);
    await page.screenshot({ path: test.info().outputPath(`d122-settings-${id}-390.png`), fullPage: true });
    await page.getByTestId("back").click();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(page.getByTestId("settings-nav")).toBeVisible();
  }
});
