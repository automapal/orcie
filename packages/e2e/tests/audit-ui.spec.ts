import { expect, test } from "@playwright/test";
import { CSRF, signInAsOwner } from "./helpers";

// U11 audit log page: the owner restarts an agent, then finds the row under Agents, with the agent's name. Screenshots for review.

test("the audit log shows a restart under Agents with the agent's name", async ({ page }) => {
  const session = await signInAsOwner(page.request);
  const agents = ((await (await page.request.get("/api/agents")).json()) as { agents: { id: string; name: string; role: string }[] }).agents;
  const a = agents.find((x) => x.role !== "hr") ?? agents[0]!;
  expect((await page.request.post(`/api/agents/${a.id}/restart`, { headers: { [CSRF]: session.csrfToken }, data: {} })).status()).toBe(200);

  await page.goto("/");
  await page.getByTestId("open-audit").click();
  await expect(page).toHaveURL(/\/audit$/);
  await expect(page.getByTestId("audit-page")).toBeVisible();
  await page.getByTestId("audit-filter").selectOption("agent."); // PR 136 / #480 [automapal-orcie-fe-2]: one Show drop-down
  const row = page.locator('[data-testid="audit-row"][data-kind="agent.restarted"]').first();
  await expect(row).toContainText("Agent restarted");
  await expect(row).toContainText(a.name);
  await page.screenshot({ path: test.info().outputPath("audit-1280.png"), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(page.getByTestId("audit-page")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("audit-390.png") });
});
