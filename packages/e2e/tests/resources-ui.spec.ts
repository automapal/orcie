import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// R: the owner changes an agent's CPU, memory and model after hire, from Manage in its DM header.
test("Manage, Resources and model: a preset and a new model are saved, shown and audited", async ({ page }) => {
  await signInAsOwner(page.request);
  const echo = async () => (await (await page.request.get("/api/agents")).json()).agents.find((a: { id: string }) => a.id === "echo");
  const before = await echo();
  const presetIndex = before.resources.cpus === 2 ? 0 : 1; // Small (1, 2 GB) or Medium (2, 4 GB): always a change
  const model = before.model === "opus" ? "haiku" : "opus";
  await page.goto("/c/dm-echo");
  await page.getByTestId("agent-menu").click();
  await expect(page.getByTestId("menu-resources")).toContainText(`(${before.resources.cpus} CPU`);
  await page.getByTestId("menu-resources").click();
  const dlg = page.getByTestId("resources-dialog");
  await expect(dlg.getByTestId("resources-host")).toContainText("Docker has");
  await dlg.getByTestId("resources-preset").nth(presetIndex).click();
  await dlg.getByTestId("resources-model").selectOption(model);
  await page.screenshot({ path: test.info().outputPath("resources.png") });
  await dlg.getByTestId("resources-save").click();
  await expect(dlg).toBeHidden();
  const want = presetIndex === 0 ? { cpus: 1, memoryMb: 2048 } : { cpus: 2, memoryMb: 4096 };
  await expect(page.getByTestId("agent-menu-note")).toContainText(`echo now has ${want.cpus} CPU, ${want.memoryMb / 1024} GB and ${model}.`);
  expect(await echo()).toMatchObject({ resources: want, model });
  const audit = (await (await page.request.get("/api/audit?kind=agent.resources")).json()).entries;
  expect(audit[0].detail).toContain(`-> ${want.cpus} CPU, ${want.memoryMb} MB, ${model}`);
});
