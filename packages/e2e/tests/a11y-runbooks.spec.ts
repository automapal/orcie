// Runbooks panel a11y [automapal-orcie-frontend]: an agent's runbooks by keyboard at 390 and 1280 in en and zh-CN, on a server of
// its own (the real runbook routes), with axe (when ORCIE_AXE points at axe.min.js) after each action: the empty panel, a new
// runbook with a bad name, one too big, saving, closing, opening, the delete ask and deleting. Focus lands on the next useful
// control, nothing scrolls sideways, and why Save is off is said next to the field.
import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { ownServer } from "./own-server";
test.use({ bypassCSP: true, reducedMotion: "reduce" });
const AXE = process.env.ORCIE_AXE ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
const focusedId = (page: Page) => page.evaluate(() => { const e = document.activeElement as HTMLElement | null; return !e || e === document.body ? "BODY" : e.dataset.testid ?? e.tagName; });
async function check(page: Page, label: string, focus?: string) {
  if (focus) await expect.poll(() => focusedId(page), { message: `${label}: focus` }).toBe(focus);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${label}: overflow`).toBeLessThanOrEqual(0);
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[]; html: string }[] }[] }> } };
    const r = await w.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ") + " " + n.html.slice(0, 120)).join(" | ")}`);
  });
  expect(v, `${label}: axe`).toEqual([]);
}
const size = (w: number) => ({ width: w, height: w === 390 ? 844 : 800 });
/** The accessible description of an element: the text of what its aria-describedby names. */
const described = (page: Page, testid: string) => page.getByTestId(testid).evaluate((el) =>
  (el.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean).map((id) => document.getElementById(id)?.textContent ?? "").join(" "));

const srv = ownServer("a11y-runbooks");
test.describe("Runbooks panel a11y", () => {
test.describe.configure({ mode: "serial" });
test.beforeAll(async () => { await srv.setup(); });
test.afterAll(async () => { await srv.teardown(); });

for (const w of [390, 1280]) for (const lang of ["en", "zh-CN"]) {
  test(`Runbooks at ${w}, ${lang}`, async ({ page }) => {
    test.setTimeout(120_000);
    const { request, cookies } = await srv.owner();
    await page.context().addCookies(cookies);
    await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), lang);
    await page.setViewportSize(size(w));
    const all = (await (await request.get(`${srv.base()}/api/agents`)).json()) as { agents: { id: string; dmId: string }[] };
    const echo = all.agents.find((a) => a.id === "echo")!;
    await page.goto(`${srv.base()}/c/${echo.dmId}`);
    await expect(page.locator("html")).toHaveAttribute("lang", lang);
    await page.getByTestId("edit-profile").click();
    await page.getByTestId("profile-tab-profile").focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByTestId("runbooks-empty")).toBeVisible();
    await check(page, `${w} ${lang} empty`, "profile-tab-runbooks");

    // New: focus goes to the name; a bad name is marked and Save says why it is off.
    await page.getByTestId("runbook-new").focus();
    await page.keyboard.press("Enter");
    await check(page, `${w} ${lang} new`, "runbook-name");
    await page.keyboard.type("Bad Name");
    await expect(page.getByTestId("runbook-name")).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByTestId("runbook-save")).toBeDisabled();
    expect(await described(page, "runbook-name")).toContain(await page.getByTestId("runbook-name-hint").textContent());
    expect(await described(page, "runbook-save")).not.toBe("");
    await check(page, `${w} ${lang} bad name`, "runbook-name");

    // Too big: the text is marked, the count is its description, and Save says why it is off.
    await page.getByTestId("runbook-name").fill("deploy");
    await page.getByTestId("runbook-text").fill("x".repeat(8193));
    await expect(page.getByTestId("runbook-text")).toHaveAttribute("aria-invalid", "true");
    expect(await described(page, "runbook-text")).toContain("8193");
    await expect(page.getByTestId("runbook-save")).toBeDisabled();
    expect(await described(page, "runbook-save")).not.toBe("");
    await check(page, `${w} ${lang} too big`);

    // Save by keyboard: focus goes to the note, and the new row is there.
    await page.getByTestId("runbook-text").fill("# Deploy\nRun the tests.");
    await expect(page.getByTestId("runbook-save")).toBeEnabled();
    await page.getByTestId("runbook-save").focus();
    await page.keyboard.press("Enter");
    await check(page, `${w} ${lang} saved`, "runbooks-note");
    await expect(page.locator('[data-testid="runbook-row"][data-name="deploy"]')).toBeVisible();

    // Cancel goes back to the row; opening it focuses the text.
    await page.getByTestId("runbook-cancel").focus();
    await page.keyboard.press("Enter");
    await check(page, `${w} ${lang} closed`, "runbook-open");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("runbook-text")).toHaveValue("# Deploy\nRun the tests.");
    await check(page, `${w} ${lang} opened`, "runbook-text");

    // The delete ask takes focus; Escape gives it back to Delete; confirming moves it to the note and the panel is empty again.
    await page.getByTestId("runbook-delete").focus();
    await page.keyboard.press("Enter");
    await check(page, `${w} ${lang} ask`, "runbook-delete-cancel");
    await page.keyboard.press("Escape");
    await check(page, `${w} ${lang} ask closed`, "runbook-delete");
    await page.keyboard.press("Enter");
    await page.getByTestId("runbook-delete-confirm").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("runbooks-empty")).toBeVisible();
    await check(page, `${w} ${lang} deleted`, "runbooks-note");
  });
}
});
