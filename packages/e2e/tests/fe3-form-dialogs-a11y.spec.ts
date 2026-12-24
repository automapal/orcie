import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { CSRF, raw, serviceToken, signInAsOwner } from "./helpers";

// #295 [automapal-orcie-fe-3]: Lay off, Add external agent, Never sees, Pause and daily limits and Resources are a dialog box
// holding a form (a form may not take role="dialog"). At 1280 and 390, in English and 简体中文, by keyboard: axe finds nothing,
// nothing scrolls sideways, and after each action focus is on the control used (or the next sensible one), not lost to the page.
// Refusals are made by answering the request with an error. If ORCIE_AXE names an axe.min.js file, each step is checked with
// axe (WCAG 2.2 AA plus best practice).
test.use({ bypassCSP: true });
const AXE = process.env.ORCIE_AXE && existsSync(process.env.ORCIE_AXE) ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
async function axeClean(page: Page, label: string) {
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
    const r = await w.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  });
  expect(v, label).toEqual([]);
}
const focused = (page: Page) => page.evaluate(() => { const e = document.activeElement as HTMLElement | null; return e?.dataset.testid ?? e?.tagName.toLowerCase(); });
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
async function isDialogBox(page: Page) {
  const d = page.getByRole("dialog");
  await expect(d).toHaveCount(1);
  expect(await d.evaluate((el) => ({ tag: el.tagName, form: !!el.querySelector("form:not([role])") }))).toEqual({ tag: "DIV", form: true });
  await expect(page.locator('form[role="dialog"]')).toHaveCount(0);
}
/** Press a control from the keyboard. */
async function enter(page: Page, testid: string) {
  await page.getByTestId(testid).focus();
  await page.keyboard.press("Enter");
}
const refuse = (status: number, code?: string) => (r: { fulfill: (o: object) => Promise<void> }) =>
  r.fulfill({ status, contentType: "application/json", body: JSON.stringify({ error: code ?? "refused" }) });
const tag = Math.random().toString(36).slice(2, 7);

let csrf = "";
let agent = { id: "", name: "", dmId: "" };
let ext = { id: "", name: "", dmId: "" };
test.beforeAll(async ({ request }) => {
  csrf = (await signInAsOwner(request)).csrfToken;
  const headers = { [CSRF]: csrf };
  const a = await (await request.post("/api/agents", { data: { name: `Dlg${tag}`, providerId: "fake" }, headers })).json();
  agent = { id: a.id, name: `Dlg${tag}`, dmId: a.dmId };
  const r = await request.post("/api/agents/external", { data: { name: `Ext${tag}` }, headers });
  expect(r.ok(), await r.text()).toBe(true);
  const e = (await r.json()).agent;
  ext = { id: e.id, name: `Ext${tag}`, dmId: e.dmId };
});
test.afterAll(async ({ request }) => {
  const headers = { [CSRF]: (await signInAsOwner(request)).csrfToken };
  for (const a of [agent, ext]) if (a.id) await request.post(`/api/agents/${a.id}/layoff`, { data: { confirm: a.name }, headers });
  // Hiring counts toward the hourly cap; move the test clock past the window, as external-ui does.
  expect((await raw("POST", "/api/test/clock", { authorization: `Bearer ${serviceToken()}` }, JSON.stringify({ advanceMs: 61 * 60_000 }))).status).toBe(200);
});

let run = 0;
for (const [width, height] of [[1280, 800], [390, 844]] as const) for (const locale of ["en", "zh-CN"] as const) {
  const n = ++run; // the agent is shared, so each test saves limits of its own
  test(`form dialogs (${width}, ${locale})`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await signInAsOwner(page.request);
    await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), locale);
    const open = async (item: string) => {
      await enter(page, "agent-menu");
      await enter(page, item);
      await isDialogBox(page);
    };
    const check = async (label: string) => {
      await axeClean(page, label);
      expect(await overflow(page), label).toBeLessThanOrEqual(0);
    };
    const close = async () => {
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
    };

    await page.goto(`/c/${agent.dmId}`);
    await expect(page.getByTestId("agent-menu")).toBeVisible();

    // Pause and daily limits: Pause keeps focus (now Resume); a saved limit moves it to the first limit; a refusal back to Save.
    await open("menu-limits");
    await expect(page.getByTestId("limits-pause")).toBeFocused();
    await check("limits");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("limits-state")).not.toBeEmpty();
    await expect.poll(() => focused(page)).toBe("limits-pause");
    await page.keyboard.press("Enter"); // resume again
    await expect.poll(() => focused(page)).toBe("limits-pause");
    await page.getByTestId("limits-actions").fill(String(200 + n));
    await enter(page, "limits-save");
    await expect(page.getByTestId("limits-saved")).toBeVisible();
    await expect.poll(() => focused(page)).toBe("limits-tokens");
    await page.route(`**/api/agents/${agent.id}/limits`, (r) => r.request().method() === "PUT" ? refuse(500)(r) : r.continue());
    await page.getByTestId("limits-actions").fill(String(300 + n));
    await enter(page, "limits-save");
    await expect(page.getByTestId("limits-error")).toBeVisible();
    await expect.poll(() => focused(page)).toBe("limits-save");
    await check("limits refused");
    await page.unroute(`**/api/agents/${agent.id}/limits`);
    await close();
    await expect.poll(() => focused(page)).toBe("agent-menu");

    // Resources: a refused Save puts focus back on Save.
    await open("menu-resources");
    await expect(page.getByTestId("resources-preset").first()).toBeVisible();
    await check("resources");
    await page.route(`**/api/agents/${agent.id}/resources`, (r) => r.request().method() === "PUT" ? refuse(500)(r) : r.continue());
    const presets = page.getByTestId("resources-preset");
    for (const i of [0, 1]) { await presets.nth(i).click(); if (await page.getByTestId("resources-save").isEnabled()) break; }
    await enter(page, "resources-save");
    await expect(page.getByTestId("resources-error")).toBeVisible();
    await expect.poll(() => focused(page)).toBe("resources-save");
    await check("resources refused");
    await page.unroute(`**/api/agents/${agent.id}/resources`);
    await close();

    // Lay off: a refusal puts focus back on Lay off (the agent stays).
    await open("menu-layoff");
    await expect(page.getByTestId("layoff-confirm")).toBeFocused();
    await check("layoff");
    await page.route(`**/api/agents/${agent.id}/layoff`, refuse(500));
    await page.keyboard.type(agent.name);
    await enter(page, "layoff-submit");
    await expect(page.getByTestId("layoff-error")).toBeVisible();
    await expect.poll(() => focused(page)).toBe("layoff-submit");
    await check("layoff refused");
    await page.unroute(`**/api/agents/${agent.id}/layoff`);
    await close();

    // Never sees (an external agent's deny list): Save keeps focus after it saves.
    await page.goto(`/c/${ext.dmId}`);
    await open("external-deny-edit");
    await expect(page.getByTestId("external-deny-option").first()).toBeVisible();
    await check("deny");
    await page.getByTestId("external-deny-option").first().check();
    await enter(page, "deny-save");
    await expect(page.getByTestId("deny-saved")).toBeVisible();
    await expect.poll(() => focused(page)).toBe("deny-save");
    await check("deny saved");
    await close();

    // Add external agent: a refused name puts focus back on Add.
    await page.goto("/");
    await enter(page, "external-add");
    await isDialogBox(page);
    await expect(page.getByTestId("external-name")).toBeFocused();
    await check("external");
    await page.route("**/api/agents/external", refuse(409, "name_taken"));
    await page.keyboard.type(`Taken${tag}`);
    await enter(page, "external-submit");
    await expect(page.getByTestId("external-error")).toBeVisible();
    await expect.poll(() => focused(page)).toBe("external-submit");
    await check("external refused");
    await page.unroute("**/api/agents/external");
    await close();
    await expect.poll(() => focused(page)).toBe("external-add");
  });
}
