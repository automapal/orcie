import { expect, test } from "@playwright/test";
import { serviceToken, signInAsOwner } from "./helpers";

// Owner decision (commander, 2026-12-15): OpenAI lists every model the ChatGPT account offers, not two built-in ones, so
// a picker can hold dozens. The e2e server has no OpenAI sign-in, so the page's model list is answered with a signed-in
// OpenAI of 60 models; nothing is saved. The filter box narrows the select, keeps the pick, and Save stays reachable.
const MODELS = Array.from({ length: 60 }, (_, i) => (i % 3 === 0 ? `gpt-5.${i}-codex` : i % 3 === 1 ? `gpt-5.${i}` : `o${i}-mini`));

for (const [width, height] of [[1280, 800], [390, 844]] as const) {
  test(`a 60-model OpenAI list in Resources at ${width}: filter, pick, Save reachable`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await signInAsOwner(page.request);
    const name = `Long ${width} ${Date.now().toString(36)}`;
    const seeded = await page.request.post("/api/test/seed-agent", { data: { name, providerId: "claude", model: "sonnet" }, headers: { authorization: `Bearer ${serviceToken()}` } });
    expect(seeded.status()).toBe(201);
    const agent = await seeded.json() as { dmId: string };
    await page.route("**/api/models", async (route) => {
      const res = await route.fetch();
      const body = await res.json() as { providers?: unknown[] };
      const openai = { id: "openai", name: "OpenAI", signedIn: true, models: MODELS, defaultModel: "gpt-5.1" };
      await route.fulfill({ response: res, json: { ...body, providers: [...(body.providers ?? []).filter((p) => (p as { id?: string }).id !== "openai"), openai] } });
    });
    await page.goto(`/c/${agent.dmId}`);
    await page.getByTestId("agent-menu").click();
    await page.getByTestId("menu-resources").click();
    const dlg = page.getByTestId("resources-dialog");
    await dlg.getByTestId("resources-provider-pick").selectOption("openai");
    const select = dlg.getByTestId("resources-model");
    await expect(select.locator("option")).toHaveCount(60);
    const filter = dlg.getByTestId("resources-model-filter");
    await expect(filter).toHaveAttribute("placeholder", "Filter 60 models");
    await filter.fill("codex");
    const picked = await select.inputValue();
    await expect(dlg.getByTestId("resources-model-matches")).toContainText("models match.");
    const values = await select.locator("option").evaluateAll((os) => os.map((o) => (o as HTMLOptionElement).value));
    expect(values.every((v) => v === picked || v.endsWith("-codex"))).toBe(true);
    await select.selectOption("gpt-5.30-codex");
    await expect(select).toHaveValue("gpt-5.30-codex");
    await filter.fill("");
    await expect(select.locator("option")).toHaveCount(60);
    await expect(select).toHaveValue("gpt-5.30-codex");
    const box = await select.boundingBox();
    expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    const save = dlg.getByTestId("resources-save");
    await save.scrollIntoViewIfNeeded();
    await expect(save).toBeInViewport();
    await filter.fill("codex");
    await filter.scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath(`openai-long-models-${width}.png`) });
    await dlg.getByTestId("resources-cancel").click();
    await expect(dlg).toBeHidden();
  });
}
