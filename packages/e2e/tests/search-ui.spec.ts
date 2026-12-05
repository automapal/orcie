import { expect, test } from "@playwright/test";
import { ECHO_DM, signInAsOwner } from "./helpers";

// Cmd/Ctrl+K opens the quick switcher; typing a word from an old message lists it with its room, and choosing it opens
// that conversation at the message. Real page, at the project's viewport (1280 desktop here; run again with a 390 viewport).
test("Ctrl+K finds an old message and opens it", async ({ page, context }) => {
  await signInAsOwner(context.request);
  await page.goto(`/c/${ECHO_DM}`);
  const word = `needle${Date.now()}`;
  await page.getByTestId("composer-input").fill(`remember the ${word} please`);
  await page.getByTestId("composer-send").click();
  await expect(page.getByTestId("message-list")).toContainText(`echo: remember the ${word}`, { timeout: 10_000 });

  await page.goto("/");
  await expect(page.getByTestId("conversation-list")).toBeVisible();
  await page.keyboard.press("Control+k");
  await expect(page.getByTestId("quick-switch")).toBeVisible();
  await page.getByTestId("quick-switch-input").fill(word);
  const hit = page.getByTestId("quick-switch-option").filter({ hasText: word }).first();
  await expect(hit).toBeVisible({ timeout: 10_000 });
  await hit.click();
  await expect(page).toHaveURL(new RegExp(`/c/${ECHO_DM}`));
  await expect(page.getByTestId("message-list")).toContainText(word);
});
