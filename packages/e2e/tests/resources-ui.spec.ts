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

// The disk limit (GAPS, 1314592): the e2e server has no disks (they need Docker), so the agents list gets disk sizes added by the
// page's own network layer, and the size change is answered the same way; this checks the screen at 1280 and 390.
for (const [width, height] of [[1280, 800], [390, 844]] as const) {
  test(`Resources: the disk shows its use, and a bigger disk is sent on its own (${width})`, async ({ page }) => {
    await signInAsOwner(page.request);
    let disk = 20;
    await page.route("**/api/agents", async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const res = await route.fetch();
      const body = await res.json() as { agents: { id: string; resources: object; browser?: boolean }[] };
      for (const a of body.agents) if (a.id === "echo") a.resources = { ...a.resources, diskGb: disk, diskUsedGb: 12.4, browserDiskGb: 2 };
      await route.fulfill({ response: res, json: body });
    });
    const sent: unknown[] = [];
    await page.route("**/api/agents/echo/resources", async (route) => {
      if (route.request().method() !== "PUT") return route.fallback();
      sent.push(route.request().postDataJSON());
      disk = 40;
      const a = (await (await page.request.get("/api/agents")).json()).agents.find((x: { id: string }) => x.id === "echo");
      await route.fulfill({ json: { agent: { ...a, resources: { ...a.resources, diskGb: 40, diskUsedGb: 12.4 } } } });
    });
    await page.setViewportSize({ width, height });
    await page.goto("/c/dm-echo");
    if (width >= 1280) await expect(page.getByText("12.4 of 20 GB disk used", { exact: false }).first()).toBeVisible();
    await page.getByTestId("agent-menu").click();
    await page.getByTestId("menu-resources").click();
    await expect(page.getByTestId("resources-disk-used")).toHaveText("12.4 of 20 GB used");
    await expect(page.getByTestId("resources-disk-10")).toBeDisabled();
    await page.getByTestId("resources-disk-40").click();
    await expect(page.getByTestId("resources-disk-save")).toHaveText("Change the disk to 40 GB");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: test.info().outputPath(`disk-${width}.png`) });
    await page.getByTestId("resources-disk-save").click();
    await expect(page.getByTestId("resources-dialog")).toHaveCount(0);
    await expect(page.getByTestId("agent-menu-note")).toHaveText("echo's disk is now 40 GB.");
    expect(sent).toEqual([{ diskGb: 40 }]);
  });
}

// D100 (commander's 1280/390 check on dbcb1412): with a second provider signed in, picking it adds the move note and the
// dialog must still fit, with its title and Save on screen at desktop and phone sizes. The e2e server has no OpenAI sign-in,
// so the page's own model list is answered with a signed-in OpenAI added; nothing is saved.
// 844x390 is a phone held sideways: there only the dialog's own scrolling keeps Save reachable.
for (const [width, height] of [[1280, 800], [390, 844], [844, 390]] as const) {
  test(`Resources at ${width}x${height}: picking another provider keeps the title and Save reachable`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await signInAsOwner(page.request);
    const name = `Mover ${width} ${Date.now().toString(36)}`;
    const seeded = await page.request.post("/api/test/seed-agent", { data: { name, providerId: "claude", model: "sonnet" }, headers: { authorization: `Bearer ${serviceToken()}` } });
    expect(seeded.status()).toBe(201);
    const agent = await seeded.json() as { id: string; dmId: string };
    await page.route("**/api/models", async (route) => {
      const res = await route.fetch();
      const body = await res.json() as { providers?: unknown[] };
      const openai = { id: "openai", name: "OpenAI", signedIn: true, models: ["gpt-5.5"], defaultModel: "gpt-5.5" };
      await route.fulfill({ response: res, json: { ...body, providers: [...(body.providers ?? []).filter((p) => (p as { id?: string }).id !== "openai"), openai] } });
    });
    await page.goto(`/c/${agent.dmId}`);
    await page.getByTestId("agent-menu").click();
    await page.getByTestId("menu-resources").click();
    const dlg = page.getByTestId("resources-dialog");
    await dlg.getByTestId("resources-provider-pick").selectOption("openai");
    await expect(dlg.getByTestId("resources-provider-move")).toContainText("Memory and work carry over.");
    await expect(dlg.getByTestId("resources-cpus")).toHaveCount(0);
    const save = dlg.getByTestId("resources-save");
    await save.scrollIntoViewIfNeeded();
    await expect(save).toBeInViewport();
    await expect(save).toBeEnabled();
    const title = dlg.getByRole("heading", { level: 2 });
    await title.scrollIntoViewIfNeeded();
    await expect(title).toBeInViewport();
    await page.screenshot({ path: test.info().outputPath(`resources-move-${width}x${height}.png`) });
    await dlg.getByTestId("resources-cancel").click();
    await expect(dlg).toBeHidden();
  });
}
