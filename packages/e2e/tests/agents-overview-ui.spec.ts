import { expect, test } from "@playwright/test";
import { serviceToken, signInAsOwner } from "./helpers";

// #393: the Agents overview. Open it from the sidebar, switch a seeded Claude agent's model inline (the same PUT /resources as
// its settings, a model change only stores), and see its usage row. Author: automapal-orcie-frontend.
test("Agents overview: open the page, switch a model, see the usage row", async ({ page }) => {
  await signInAsOwner(page.request);
  const name = `Ov ${Date.now().toString(36)}`;
  const seeded = await page.request.post("/api/test/seed-agent", { data: { name, providerId: "claude", model: "sonnet" }, headers: { authorization: `Bearer ${serviceToken()}` } });
  expect(seeded.status()).toBe(201);
  const agent = await seeded.json() as { id: string };
  await page.goto("/");
  await page.getByTestId("open-agents").click();
  await expect(page).toHaveURL(/\/agents$/);
  await expect(page.getByTestId("agents-overview")).toBeVisible();
  const row = page.getByTestId(`overview-row-${agent.id}`);
  await expect(row).toBeVisible();
  await expect(row.getByTestId(`overview-usage-${agent.id}-7d`)).toBeVisible();
  await expect(row.getByTestId(`overview-work-${agent.id}`)).toBeVisible();
  await row.getByTestId(`overview-model-${agent.id}`).selectOption("claude/opus");
  await row.getByTestId(`overview-save-${agent.id}`).click();
  await expect(row.getByTestId(`overview-confirm-${agent.id}`)).toBeHidden();
  await expect.poll(async () => ((await (await page.request.get("/api/agents")).json()).agents.find((a: { id: string }) => a.id === agent.id) as { model: string }).model).toBe("opus");
  await page.reload();
  await expect(page.getByTestId(`overview-model-${agent.id}`)).toHaveValue("claude/opus");
  await page.setViewportSize({ width: 320, height: 640 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
