import { expect, test } from "@playwright/test";
import { CSRF, signInAsOwner } from "./helpers";

// U4 agent menu in the DM header: Restart, and Lay off with the exact name typed and an archive. The laid-off agent leaves
// the sidebar and the org chart; HR has no Lay off. Screenshot of the dialog for review.

const letters = () => Array.from({ length: 6 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");

test("restart, then lay off with the typed name and an archive", async ({ page }) => {
  const session = await signInAsOwner(page.request);
  const name = `Menu${letters()}`;
  const made = await page.request.post("/api/agents", { headers: { [CSRF]: session.csrfToken }, data: { name, providerId: "fake" } });
  expect(made.status()).toBe(201);
  const agent = (await made.json()) as { id: string; dmId: string };

  await page.goto(`/c/${agent.dmId}`);
  await page.getByTestId("agent-menu").click();
  await page.getByTestId("menu-restart").click();
  await expect(page.getByTestId("agent-menu-note")).toHaveText(`${name} was restarted.`);

  await page.getByTestId("agent-menu").click();
  await page.getByTestId("menu-layoff").click();
  await expect(page.getByTestId("layoff-submit")).toBeDisabled();
  await page.getByTestId("layoff-confirm").fill(name.toLowerCase());
  await expect(page.getByTestId("layoff-submit")).toBeDisabled();
  await page.getByTestId("layoff-confirm").fill(name);
  await page.screenshot({ path: test.info().outputPath("layoff-1280.png") });
  await page.getByTestId("layoff-submit").click();

  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByTestId("flash")).toContainText(`${name} was laid off. A copy of its files is in Orcie's data folder`);
  const left = ((await (await page.request.get("/api/agents")).json()) as { agents: { id: string }[] }).agents;
  expect(left.some((a) => a.id === agent.id)).toBe(false);
  await page.goto("/org");
  await expect(page.locator(`[data-testid="org-node"][data-id="${agent.id}"]`)).toHaveCount(0);
});

test("HR's menu has Restart but no Lay off", async ({ page }) => {
  await signInAsOwner(page.request);
  const hr = ((await (await page.request.get("/api/agents")).json()) as { agents: { role: string; dmId: string }[] }).agents.find((a) => a.role === "hr")!;
  await page.goto(`/c/${hr.dmId}`);
  await page.getByTestId("agent-menu").click();
  await expect(page.getByTestId("menu-restart")).toBeVisible();
  await expect(page.getByTestId("menu-layoff")).toHaveCount(0);
});
