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

test("autonomy from the agent menu: supervised, autonomous set and revert", async ({ page }) => {
  await signInAsOwner(page.request);
  // #576: the server slice that accepts autonomous may not have landed yet; keep the menu state in the stubbed agent list.
  let autonomy: "supervised" | "autonomous" | undefined;
  let lastPut: unknown;
  await page.route("**/api/agents", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const res = await route.fetch();
    const body = (await res.json()) as { agents: { id: string; autonomy?: string }[] };
    const echo = body.agents.find((a) => a.id === "echo");
    if (echo) { if (autonomy) echo.autonomy = autonomy; else delete echo.autonomy; }
    await route.fulfill({ response: res, body: JSON.stringify(body), contentType: "application/json" });
  });
  await page.route("**/api/agents/echo/autonomy", async (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    const body = route.request().postDataJSON() as { level?: string };
    lastPut = body;
    autonomy = body.level === "autonomous" || body.level === "supervised" ? body.level : undefined;
    await route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });
  await page.goto("/c/dm-echo");
  await page.getByTestId("agent-menu").click();
  await expect(page.getByTestId("autonomy-off")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("autonomy-autonomous")).toBeEnabled();
  await page.getByTestId("autonomy-supervised").click();
  await expect(page.getByTestId("agent-menu-note")).toContainText("is set to Supervised");
  expect(lastPut).toEqual({ level: "supervised" });
  await page.getByTestId("agent-menu").click();
  await expect(page.getByTestId("autonomy-supervised")).toHaveAttribute("aria-checked", "true");
  await page.getByTestId("autonomy-autonomous").click();
  await expect(page.getByTestId("autonomy-dialog")).toContainText("can change its own instructions and runbooks");
  await page.getByTestId("autonomy-cancel").click();
  await expect(page.getByTestId("autonomy-dialog")).toHaveCount(0);
  expect(lastPut).toEqual({ level: "supervised" });
  await page.getByTestId("agent-menu").click();
  await page.getByTestId("autonomy-autonomous").click();
  await page.getByTestId("autonomy-confirm").click();
  await expect(page.getByTestId("agent-menu-note")).toContainText("is set to Autonomous");
  expect(lastPut).toEqual({ level: "autonomous" });
  await page.getByTestId("agent-menu").click();
  await expect(page.getByTestId("autonomy-autonomous")).toHaveAttribute("aria-checked", "true");
  await page.getByTestId("autonomy-off").click();
  await expect(page.getByTestId("agent-menu-note")).toContainText("acts only when asked");
  expect(lastPut).toEqual({ level: "off" });
  await page.getByTestId("agent-menu").click();
  await expect(page.getByTestId("autonomy-off")).toHaveAttribute("aria-checked", "true");
});
