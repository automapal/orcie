import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { CSRF, serviceToken, signInAsOwner } from "./helpers";

// #319 [automapal-orcie-fe-2] The model picker (ModelSelect) in Resources with a 60-model list, and @mention chips (MentionChips),
// by keyboard at 1280 and 390, in English and 简体中文. Typing in the filter announces the count; Enter goes to the list (no
// submit); Esc clears the typed words and keeps the dialog open with focus in the filter; Esc again closes it, and focus goes
// back to the page, not lost. An owner message "请@<agent>看看" (no spaces around the @, as Chinese is written) shows a chip.
// Nothing scrolls sideways, and if ORCIE_AXE names an axe.min.js file the dialog and the message have 0 axe violations
// (WCAG 2.2 AA plus best practice). The e2e server has no OpenAI sign-in, so /api/models is answered here; nothing is saved.
test.use({ bypassCSP: true });
const AXE = process.env.ORCIE_AXE && existsSync(process.env.ORCIE_AXE) ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
async function axeClean(page: Page, selector: string, label: string) {
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async (sel) => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
    const r = await w.axe.run({ include: [[sel]] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  }, selector);
  expect(v, label).toEqual([]);
}
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const MODELS = Array.from({ length: 60 }, (_, i) => (i % 3 === 0 ? `gpt-5.${i}-codex` : i % 3 === 1 ? `gpt-5.${i}` : `o${i}-mini`));

for (const lang of ["en", "zh-CN"] as const) for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  test(`model filter and mention chips by keyboard at ${w}, ${lang}`, async ({ page }) => {
    const session = await signInAsOwner(page.request);
    const name = `ms${Date.now().toString(36)}${w}`;
    const seeded = await page.request.post("/api/test/seed-agent", { data: { name, providerId: "claude", model: "sonnet" }, headers: { authorization: `Bearer ${serviceToken()}` } });
    expect(seeded.status()).toBe(201);
    const { dmId } = await seeded.json() as { dmId: string };
    const text = `请@${name}看看`;
    expect((await page.request.post(`/api/conversations/${dmId}/messages`, { data: { text, clientMessageId: `p319-${name}-${lang}` }, headers: { [CSRF]: session.csrfToken } })).ok()).toBe(true);
    await page.route("**/api/models", async (route) => {
      const res = await route.fetch();
      const body = await res.json() as { providers?: unknown[] };
      const openai = { id: "openai", name: "OpenAI", signedIn: true, models: MODELS, defaultModel: "gpt-5.1" };
      await route.fulfill({ response: res, json: { ...body, providers: [...(body.providers ?? []).filter((p) => (p as { id?: string }).id !== "openai"), openai] } });
    });
    await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), lang);
    await page.setViewportSize({ width: w, height: h });
    await page.goto(`/c/${dmId}`);
    await expect(page.locator("html")).toHaveAttribute("lang", lang);

    // The chip, in Chinese text with no space before the @.
    const post = page.getByTestId("message").filter({ hasText: text });
    await expect(post.locator(".at")).toHaveText(`@${name}`);
    expect(await sideways(page), `${w} ${lang} chip: sideways`).toBeLessThanOrEqual(0);
    await axeClean(page, '[data-testid="message"]', `${w} ${lang} chip`);

    await page.getByTestId("agent-menu").click();
    await page.getByTestId("menu-resources").click();
    const dlg = page.getByTestId("resources-dialog");
    await dlg.getByTestId("resources-provider-pick").selectOption("openai");
    const select = dlg.getByTestId("resources-model");
    await expect(select.locator("option")).toHaveCount(60);
    const filter = dlg.getByTestId("resources-model-filter");
    const matches = dlg.getByTestId("resources-model-matches");
    // The status is there (empty) before anything is typed, so the first count is read out.
    await expect(matches).toHaveAttribute("role", "status");
    await expect(matches).toBeEmpty();
    await expect(filter).toHaveAttribute("aria-describedby", (await matches.getAttribute("id"))!);
    await axeClean(page, '[data-testid="resources-dialog"]', `${w} ${lang} open`);

    // Type, then Enter: focus on the list, the dialog stays, nothing is saved.
    await filter.focus();
    await page.keyboard.type("codex");
    await expect(matches).not.toBeEmpty();
    await page.keyboard.press("Enter");
    await expect(select).toBeFocused();
    await expect(dlg).toBeVisible();
    expect(await sideways(page), `${w} ${lang} filtered: sideways`).toBeLessThanOrEqual(0);
    if (w === 390) for (const b of [filter, select]) expect((await b.boundingBox())!.height, "a 44 px tap target on a phone").toBeGreaterThanOrEqual(44);
    await axeClean(page, '[data-testid="resources-dialog"]', `${w} ${lang} filtered`);
    await page.screenshot({ path: test.info().outputPath(`p319-filter-${w}-${lang}.png`) });

    // ArrowDown from the filter also goes to the list.
    await filter.focus();
    await page.keyboard.press("ArrowDown");
    await expect(select).toBeFocused();

    // Esc in the filter clears it and keeps the dialog open, focus in the filter; Esc again closes the dialog.
    await filter.focus();
    await page.keyboard.press("Escape");
    await expect(filter).toHaveValue("");
    await expect(filter).toBeFocused();
    await expect(dlg).toBeVisible();
    await expect(select.locator("option")).toHaveCount(60);
    await page.keyboard.press("Escape");
    await expect(dlg).toBeHidden();
    await expect.poll(() => page.evaluate(() => document.activeElement && document.activeElement !== document.body)).toBe(true);
  });
}
