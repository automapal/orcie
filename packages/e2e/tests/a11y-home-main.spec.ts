import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// Axe on `/` at 320 px: at phone width the sidebar is the Home screen (the chat main is display:none), so the visible
// sidebar is the page's main landmark and carries the h1; at 1280 the sidebar stays the navigation landmark beside the
// chat main. [automapal-orcie-fe-4]

const HOME = { en: "Home", "zh-CN": "首页" } as const;

for (const width of [320, 390] as const) {
  for (const locale of ["en", "zh-CN"] as const) {
    test(`phone home is the main landmark with one h1 (${width}, ${locale})`, async ({ page }) => {
      await signInAsOwner(page.request);
      await page.setViewportSize({ width, height: 800 });
      await page.addInitScript((l) => { try { localStorage.setItem("orcie.locale", l); } catch { /* none */ } }, locale);
      await page.goto("/");
      const list = page.getByTestId("conversation-list");
      await expect(list).toBeVisible();
      await expect(page.getByRole("main")).toHaveCount(1);
      await expect(page.getByRole("main")).toHaveAttribute("data-testid", "conversation-list");
      await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(HOME[locale]);
      // Opening the checklist swaps the main landmark to the checklist page, with no second main or h1.
      if (await page.getByTestId("gs-phone").isVisible()) {
        await page.getByTestId("gs-phone").click();
        await expect(page.getByTestId("get-started")).toBeVisible();
        await expect(list).toBeHidden();
        await expect(page.getByRole("main")).toHaveCount(1);
        await expect(page.getByRole("main")).toHaveAttribute("class", "chat");
        await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
        await expect(page.getByTestId("get-started").getByRole("heading", { level: 1 })).toBeVisible();
      }
    });
  }
}

test("desktop home keeps the sidebar as navigation beside one main and h1", async ({ page }) => {
  await signInAsOwner(page.request);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  const list = page.getByTestId("conversation-list");
  await expect(list).toBeVisible();
  await expect(list).toHaveAttribute("role", "navigation");
  await expect(page.getByRole("navigation", { name: "Conversations" })).toBeVisible();
  await expect(page.getByRole("main")).toHaveCount(1);
  await expect(page.getByRole("main")).not.toHaveAttribute("data-testid", "conversation-list");
  await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
  await expect(page.getByTestId("get-started").getByRole("heading", { level: 1 })).toBeVisible();
});
