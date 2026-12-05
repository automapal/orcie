import { expect, test } from "@playwright/test";
import { serviceToken, signInAsOwner } from "./helpers";

// R: the owner changes an agent's CPU, memory and model after hire, from Manage in its DM header.
// P0: the model list is the agent's own provider's. The seeded echo agent is on the test-only `fake` provider, which isn't in
// PROVIDERS, so it has nothing to switch to (lead, fail closed). The e2e server can't hire a Claude agent (Claude isn't
// signed in there), so the model switch itself is covered by the unit tests until it can.
test("Manage, Resources and model: a preset is saved, shown and audited; a test-provider agent has no model to switch to", async ({ page }) => {
  await signInAsOwner(page.request);
  const echo = async () => (await (await page.request.get("/api/agents")).json()).agents.find((a: { id: string }) => a.id === "echo");
  const before = await echo();
  const presetIndex = before.resources.cpus === 2 ? 0 : 1; // Small (1, 2 GB) or Medium (2, 4 GB): always a change
  const model = before.model;
  await page.goto("/c/dm-echo");
  await page.getByTestId("agent-menu").click();
  await expect(page.getByTestId("menu-resources")).toContainText(`(${before.resources.cpus} CPU`);
  await page.getByTestId("menu-resources").click();
  const dlg = page.getByTestId("resources-dialog");
  await expect(dlg.getByTestId("resources-host")).toContainText("Docker has");
  await dlg.getByTestId("resources-preset").nth(presetIndex).click();
  const options = dlg.getByTestId("resources-model").locator("option");
  await expect(options).toHaveCount(1);
  await expect(options.first()).toHaveAttribute("value", model);
  await page.screenshot({ path: test.info().outputPath("resources.png") });
  await dlg.getByTestId("resources-save").click();
  await expect(dlg).toBeHidden();
  const want = presetIndex === 0 ? { cpus: 1, memoryMb: 2048 } : { cpus: 2, memoryMb: 4096 };
  await expect(page.getByTestId("agent-menu-note")).toContainText(`echo now has ${want.cpus} CPU, ${want.memoryMb / 1024} GB and ${model}.`);
  expect(await echo()).toMatchObject({ resources: want, model });
  const audit = (await (await page.request.get("/api/audit?kind=agent.resources")).json()).entries;
  expect(audit[0].detail).toContain(`-> ${want.cpus} CPU, ${want.memoryMb} MB, ${model}`);
});

// P0: a Claude agent switches model within Claude's models. Seeded through the test route, since the e2e server has no Claude
// sign-in (lead: seed, don't fake a sign-in); a model change only stores, so no container is needed.
test("Resources: a Claude agent offers only Claude's models and switches between them", async ({ page }) => {
  await signInAsOwner(page.request);
  const name = `Claude ${Date.now().toString(36)}`;
  const seeded = await page.request.post("/api/test/seed-agent", { data: { name, providerId: "claude", model: "sonnet" }, headers: { authorization: `Bearer ${serviceToken()}` } });
  expect(seeded.status()).toBe(201);
  const agent = await seeded.json() as { id: string; dmId: string };
  await page.goto(`/c/${agent.dmId}`);
  await page.getByTestId("agent-menu").click();
  await page.getByTestId("menu-resources").click();
  const dlg = page.getByTestId("resources-dialog");
  await expect(dlg.getByTestId("resources-provider")).toContainText("AI provider: Claude");
  const options = dlg.getByTestId("resources-model").locator("option");
  await expect(options).toHaveCount(3);
  expect(await options.evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value))).toEqual(["sonnet", "opus", "haiku"]);
  await dlg.getByTestId("resources-model").selectOption("opus");
  await dlg.getByTestId("resources-save").click();
  await expect(dlg).toBeHidden();
  await expect(page.getByTestId("agent-menu-note")).toContainText("and opus.");
  const after = (await (await page.request.get("/api/agents")).json()).agents.find((a: { id: string }) => a.id === agent.id);
  expect(after).toMatchObject({ providerId: "claude", model: "opus" });
});
