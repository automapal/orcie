import { expect, test } from "@playwright/test";
import { CSRF, signInAsOwner } from "./helpers";

// U8 in the web UI: Pause all is one click from the sidebar, the banner shows on every page with Resume, a message sent
// while paused is kept and answered after Resume, and an agent's autonomy is set from its menu. Workers are 1, so pausing
// the instance cannot disturb another spec; the instance is resumed in afterEach whatever happens.

test.afterEach(async ({ page }) => {
  const s = await signInAsOwner(page.request);
  await page.request.post("/api/resume", { headers: { [CSRF]: s.csrfToken }, data: {} });
});

test("Pause all, banner everywhere, message kept, Resume answers it", async ({ page }) => {
  await signInAsOwner(page.request);
  await page.goto("/c/dm-echo");
  await page.getByTestId("pause-all").click();
  await expect(page.getByTestId("pause-banner")).toContainText("All agents are paused");
  await expect(page.getByTestId("paused-tag")).toBeVisible();
  expect(((await (await page.request.get("/api/pause")).json()) as { paused: boolean }).paused).toBe(true);

  const text = `while paused ${Date.now()}`;
  await page.getByTestId("composer-input").fill(text);
  await page.getByTestId("composer-send").click();
  await expect(page.getByTestId("message-list")).toContainText(text);
  await page.waitForTimeout(1500);
  await expect(page.getByTestId("message-list")).not.toContainText(`echo: ${text}`);
  await page.screenshot({ path: test.info().outputPath("paused-1280.png") });

  await page.goto("/org");
  await expect(page.getByTestId("pause-banner")).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: test.info().outputPath("paused-390.png") });
  await page.setViewportSize({ width: 1280, height: 800 });

  await page.getByTestId("resume-all").click();
  await expect(page.getByTestId("pause-banner")).toHaveCount(0);
  await expect(page.getByTestId("pause-all")).toBeVisible();
  await page.goto("/c/dm-echo");
  await expect(page.getByTestId("message-list")).toContainText(`echo: ${text}`, { timeout: 15_000 });
});

test("autonomy from the agent menu: supervised, then off; autonomous not offered yet", async ({ page }) => {
  await signInAsOwner(page.request);
  await page.goto("/c/dm-echo");
  await page.getByTestId("agent-menu").click();
  await expect(page.getByTestId("autonomy-off")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("autonomy-autonomous")).toBeDisabled();
  await page.getByTestId("autonomy-supervised").click();
  await expect(page.getByTestId("agent-menu-note")).toContainText("can now act on its own");
  const echo = async () => ((await (await page.request.get("/api/agents")).json()) as { agents: { id: string; autonomy?: string }[] }).agents.find((a) => a.id === "echo");
  expect((await echo())?.autonomy).toBe("supervised");
  await page.getByTestId("agent-menu").click();
  await expect(page.getByTestId("autonomy-supervised")).toHaveAttribute("aria-checked", "true");
  await page.getByTestId("autonomy-off").click();
  await expect(page.getByTestId("agent-menu-note")).toContainText("acts only when asked");
  expect((await echo())?.autonomy).toBeUndefined();
});
