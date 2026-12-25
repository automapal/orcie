// #324 [automapal-orcie-fe-2] RunbooksPanel and the org chart's Edit dialog at 1280 and 390, in English and 简体中文, by keyboard,
// with axe (when ORCIE_AXE points at axe.min.js) after each action. Escape in the runbook editor closes it onto the runbook's row
// (or New) when nothing typed would be lost, else only moves focus to Cancel; Escape with the org manager confirm shown cancels the
// confirm onto Save and the next one closes the dialog onto Edit. Fields are named by their labels alone, nothing scrolls
// sideways, and at 390 every control is at least 44px each way.
import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { CSRF, signInAsOwner } from "./helpers";
import { ownServer } from "./own-server";
test.use({ bypassCSP: true, reducedMotion: "reduce" });
const AXE = process.env.ORCIE_AXE && existsSync(process.env.ORCIE_AXE) ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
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
/** Visible buttons, inputs, selects and textareas inside `scope` smaller than 44px either way (only checked at 390). */
const small = (page: Page, scope: string) => page.locator(scope).evaluate((root) => [...root.querySelectorAll<HTMLElement>("button, input, select, textarea")]
  .filter((e) => e.getClientRects().length > 0).map((e) => ({ id: e.dataset.testid ?? e.tagName, r: e.getBoundingClientRect() }))
  .filter(({ r }) => r.width < 44 || r.height < 44).map(({ id, r }) => `${id} ${Math.round(r.width)}x${Math.round(r.height)}`));
const size = (w: number) => ({ width: w, height: w === 390 ? 844 : 800 });
const shot = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: false });
const WORDS = {
  en: { name: "Name", reportsTo: "Reports to", team: "Team", resp: "Responsibilities" },
  "zh-CN": { name: "名称", reportsTo: "汇报给", team: "团队", resp: "职责" },
} as const;

const srv = ownServer("p324-runbooks");
test.describe("#324 runbooks by keyboard", () => {
  test.describe.configure({ mode: "serial" });
  test.beforeAll(async () => { await srv.setup(); });
  test.afterAll(async () => { await srv.teardown(); });

  for (const w of [1280, 390]) for (const lang of ["en", "zh-CN"] as const) {
    test(`runbooks at ${w}, ${lang}`, async ({ page }) => {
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
      await expect(page.getByTestId("runbooks-panel")).toBeVisible();
      const book = `p324-${w}-${lang.toLowerCase()}`;

      // An empty New draft: Escape closes it onto New.
      await page.getByTestId("runbook-new").focus();
      await page.keyboard.press("Enter");
      await check(page, `${w} ${lang} new`, "runbook-name");
      // The name is the label alone; the hint is its description.
      await expect(page.getByRole("textbox", { name: WORDS[lang].name, exact: true })).toHaveAttribute("data-testid", "runbook-name");
      if (w === 390) expect(await small(page, '[data-testid="runbook-editor"]'), "390 new: tap targets").toEqual([]);
      await shot(page, `runbook-new-${w}-${lang}`);
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("runbook-editor")).toHaveCount(0);
      await check(page, `${w} ${lang} new escaped`, "runbook-new");

      // A typed name would be lost: Escape only moves focus to Cancel; Enter on Cancel closes.
      await page.keyboard.press("Enter");
      await page.keyboard.type(book);
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("runbook-name")).toHaveValue(book);
      await check(page, `${w} ${lang} dirty escape`, "runbook-cancel");
      await shot(page, `runbook-dirty-${w}-${lang}`);

      // Save it, then Escape (nothing unsaved) closes onto its row.
      await page.getByTestId("runbook-text").fill("# Deploy\nRun the tests.");
      await page.getByTestId("runbook-save").focus();
      await page.keyboard.press("Enter");
      await check(page, `${w} ${lang} saved`, "runbooks-note");
      await page.getByTestId("runbook-text").focus();
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("runbook-editor")).toHaveCount(0);
      const row = page.locator(`[data-testid="runbook-row"][data-name="${book}"]`).getByTestId("runbook-open");
      await expect(row).toBeFocused();
      await check(page, `${w} ${lang} saved escaped`);

      // Open it, change a word: Escape goes to Cancel and keeps the words.
      await page.keyboard.press("Enter");
      await check(page, `${w} ${lang} opened`, "runbook-text");
      // Caret to the end once the saved words are in. Control+End is no caret move on macOS (commander's run typed at the start),
      // so set it directly: where the caret starts isn't what this checks.
      await expect(page.getByTestId("runbook-text")).toHaveValue("# Deploy\nRun the tests.");
      await page.getByTestId("runbook-text").evaluate((e: HTMLTextAreaElement) => e.setSelectionRange(e.value.length, e.value.length));
      await page.keyboard.type(" Twice.");
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("runbook-text")).toHaveValue("# Deploy\nRun the tests. Twice.");
      await check(page, `${w} ${lang} opened dirty escape`, "runbook-cancel");

      // The delete ask: Escape closes the ask only, onto Delete; then delete for real.
      await page.getByTestId("runbook-delete").focus();
      await page.keyboard.press("Enter");
      await check(page, `${w} ${lang} ask`, "runbook-delete-cancel");
      if (w === 390) expect(await small(page, '[data-testid="runbook-editor"]'), "390 ask: tap targets").toEqual([]);
      await shot(page, `runbook-ask-${w}-${lang}`);
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("runbook-editor")).toBeVisible();
      await check(page, `${w} ${lang} ask escaped`, "runbook-delete");
      await page.keyboard.press("Enter");
      await page.getByTestId("runbook-delete-confirm").focus();
      await page.keyboard.press("Enter");
      await check(page, `${w} ${lang} deleted`, "runbooks-note");
    });
  }
});

test.describe("#324 org Edit dialog by keyboard", () => {
  const tag = Math.random().toString(36).slice(2, 7);
  let lead = "", report = "";
  test.beforeAll(async ({ request }) => {
    const s = await signInAsOwner(request);
    const headers = { [CSRF]: s.csrfToken };
    const mk = async (name: string) => ((await (await request.post("/api/agents", { data: { name, providerId: "fake" }, headers })).json()) as { id: string }).id;
    lead = await mk(`p324-lead-${tag}`);
    report = await mk(`p324-report-${tag}`);
    const r = await request.patch(`/api/agents/${report}`, { data: { org: { manager: lead, team: `Docs ${tag}` } }, headers });
    expect(r.ok(), await r.text()).toBe(true);
  });

  for (const w of [1280, 390]) for (const lang of ["en", "zh-CN"] as const) {
    test(`org at ${w}, ${lang}`, async ({ page }) => {
      await page.setViewportSize(size(w));
      await signInAsOwner(page.request);
      await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), lang);
      await page.goto("/org");
      await expect(page.locator(`[data-testid="org-node"][data-id="${report}"]`)).toBeVisible();
      const edit = page.locator(`[data-testid="org-node"][data-id="${report}"]`).locator("xpath=..").getByTestId("org-edit");
      await edit.focus();
      await page.keyboard.press("Enter");
      await check(page, `${w} ${lang} org edit`, "org-manager");
      // Each field is named by its label alone.
      const dialog = page.getByRole("dialog");
      await expect(dialog.getByRole("combobox", { name: WORDS[lang].reportsTo, exact: true })).toHaveAttribute("data-testid", "org-manager");
      await expect(dialog.getByRole("textbox", { name: WORDS[lang].resp, exact: true })).toHaveAttribute("data-testid", "org-responsibilities");
      // Near the limit the counter shows: it describes the team field, which keeps its name.
      await page.getByTestId("org-team").fill("x".repeat(55));
      await expect(dialog.getByRole("combobox", { name: WORDS[lang].team, exact: true }).or(dialog.getByRole("textbox", { name: WORDS[lang].team, exact: true }))).toHaveAttribute("data-testid", "org-team");
      await expect(page.getByTestId("org-team")).toHaveAccessibleDescription(/^55\/\d+$/);
      await check(page, `${w} ${lang} org counter`);
      if (w === 390) expect(await small(page, '[data-testid="org-form"]'), "390 org: tap targets").toEqual([]);
      await shot(page, `org-edit-${w}-${lang}`);

      // The manager confirm: Escape cancels it onto Save; the next Escape closes the dialog onto Edit.
      const patch = `**/api/agents/${report}`;
      await page.route(patch, (r) => r.request().method() === "PATCH" ? r.fulfill({ status: 409, json: { code: "manager_confirm", agents: [{ id: report, name: `p324-report-${tag}` }] } }) : r.fallback());
      await page.getByTestId("org-team").fill(`Docs ${tag} ${w}`);
      await page.getByTestId("org-save").focus();
      await page.keyboard.press("Enter");
      await expect(page.getByTestId("org-confirm")).toBeVisible();
      await check(page, `${w} ${lang} org confirm`, "org-confirm-no");
      if (w === 390) expect(await small(page, '[data-testid="org-form"]'), "390 confirm: tap targets").toEqual([]);
      await shot(page, `org-confirm-${w}-${lang}`);
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("org-confirm")).toHaveCount(0);
      await expect(page.getByTestId("org-form")).toBeVisible();
      await check(page, `${w} ${lang} org confirm escaped`, "org-save");
      await page.unroute(patch);
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("org-form")).toHaveCount(0);
      await check(page, `${w} ${lang} org closed`, "org-edit");
    });
  }
});
