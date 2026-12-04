import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// U3 org chart (web-ui-parity): You at the top, every agent under it (no manager field in the contract yet),
// /org survives a reload, and clicking an agent opens its direct message. Screenshots at 1280 and 390 px for review.

type Agent = { id: string; name: string; dmId: string };

test("org chart lists every agent under You and opens the DM on click", async ({ page }) => {
  await signInAsOwner(page.request);
  await page.goto("/");
  const agents = ((await (await page.request.get("/api/agents")).json()) as { agents: Agent[] }).agents;
  expect(agents.length).toBeGreaterThan(0);
  await page.getByTestId("open-org").click();
  await expect(page).toHaveURL(/\/org$/);
  await expect(page.getByTestId("org-chart")).toBeVisible();
  await expect(page.getByTestId("org-you")).toContainText(`${agents.length} ${agents.length === 1 ? "agent" : "agents"}`);
  await expect(page.getByTestId("org-node")).toHaveCount(agents.length);
  await page.screenshot({ path: test.info().outputPath("org-1280.png"), fullPage: true });

  await page.reload();
  await expect(page.getByTestId("org-chart")).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId("org-chart")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("org-390.png"), fullPage: true });

  const first = agents[0]!;
  await page.locator(`[data-testid="org-node"][data-id="${first.id}"]`).click();
  await expect(page).toHaveURL(new RegExp(`/c/${first.dmId}$`));
});
