// Lead #385 [automapal-orcie-fe-3]: Tasks and Runbooks a11y in en and zh-CN. While a runbook Save or Delete runs, its buttons stay
// focusable with aria-disabled (never disabled), keep focus, and ignore a second press and Escape; a refusal describes the button
// that was pressed (Save, Delete, and a task's Cancel), so the reason is linked to its control. Test ids: fe3-rb-save-busy,
// fe3-rb-delete-busy, fe3-task-refusal-describes (spec 08).
import { expect, test, type Page, type Route } from "@playwright/test";
import { CSRF, signInAsOwner } from "./helpers";
import { ownServer } from "./own-server";

const focusedId = (page: Page) => page.evaluate(() => { const e = document.activeElement as HTMLElement | null; return !e || e === document.body ? "BODY" : e.dataset.testid ?? e.tagName; });
/** The accessible description of an element: the text of what its aria-describedby names. */
const described = (page: Page, sel: string) => page.locator(sel).evaluate((el) =>
  (el.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean).map((id) => document.getElementById(id)?.textContent ?? "").join(" "));
const setLang = (page: Page, lang: string) => page.addInitScript((l) => localStorage.setItem("orcie.locale", l), lang);
/** Holds the next request of `method` on the runbook routes until `release` is called, then refuses it with a 500. */
async function holdRunbook(page: Page, method: string) {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  let seen = false;
  await page.route("**/api/agents/*/runbooks/*", async (route: Route) => {
    if (route.request().method() !== method || seen) return route.continue();
    seen = true;
    await gate;
    await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "boom" }) });
  });
  return { release, arrived: () => seen };
}
async function expectBusy(page: Page, testid: string) {
  const b = page.getByTestId(testid);
  await expect(b).toHaveAttribute("aria-disabled", "true");
  expect(await b.evaluate((el) => (el as HTMLButtonElement).disabled), `${testid} is not disabled`).toBe(false);
}

const srv = ownServer("fe3-a11y-385");
test.describe("Runbooks busy and refusals", () => {
  test.describe.configure({ mode: "serial" });
  test.beforeAll(async () => { await srv.setup(); });
  test.afterAll(async () => { await srv.teardown(); });

  for (const lang of ["en", "zh-CN"]) {
    test(`fe3-rb-save-busy, fe3-rb-delete-busy (${lang})`, async ({ page }) => {
      test.setTimeout(90_000);
      const { request, cookies } = await srv.owner();
      await page.context().addCookies(cookies);
      await setLang(page, lang);
      const all = (await (await request.get(`${srv.base()}/api/agents`)).json()) as { agents: { id: string; dmId: string }[] };
      const echo = all.agents.find((a) => a.id === "echo")!;
      await page.goto(`${srv.base()}/c/${echo.dmId}`);
      await expect(page.locator("html")).toHaveAttribute("lang", lang);
      await page.getByTestId("edit-profile").click();
      await page.getByTestId("profile-tab-profile").focus();
      await page.keyboard.press("ArrowRight");
      await page.getByTestId("runbook-new").click();
      const name = `rb-${lang.toLowerCase()}`;
      await page.getByTestId("runbook-name").fill(name);
      await page.getByTestId("runbook-text").fill("Step one.");

      // Save, held: it stays focused and aria-disabled; Escape and Cancel do nothing while it runs. Refused: Save is described by why.
      const save = await holdRunbook(page, "PUT");
      await page.getByTestId("runbook-save").focus();
      await page.keyboard.press("Enter");
      await expect.poll(save.arrived).toBe(true);
      await expectBusy(page, "runbook-save");
      await expectBusy(page, "runbook-cancel");
      expect(await focusedId(page)).toBe("runbook-save");
      await page.keyboard.press("Escape");
      await page.getByTestId("runbook-cancel").click({ force: true }); // aria-disabled: Playwright waits for enabled unless forced
      await expect(page.getByTestId("runbook-editor")).toBeVisible();
      save.release();
      await expect(page.getByTestId("runbooks-error")).toBeVisible();
      await expect(page.getByTestId("runbook-save")).toHaveAttribute("aria-disabled", "false");
      expect(await described(page, '[data-testid="runbook-save"]')).toContain(await page.getByTestId("runbooks-error").textContent());
      await page.unrouteAll({ behavior: "wait" });

      // Saved for real; then Delete, held: the ask's buttons stay focused and aria-disabled; refused, Delete is described by why.
      await page.getByTestId("runbook-save").click();
      await expect(page.getByTestId("runbooks-note")).toBeVisible();
      await page.getByTestId("runbook-delete").click();
      const del = await holdRunbook(page, "DELETE");
      await page.getByTestId("runbook-delete-confirm").focus();
      await page.keyboard.press("Enter");
      await expect.poll(del.arrived).toBe(true);
      await expectBusy(page, "runbook-delete-confirm");
      await expectBusy(page, "runbook-delete-cancel");
      expect(await focusedId(page)).toBe("runbook-delete-confirm");
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("runbook-delete-ask")).toBeVisible();
      del.release();
      await expect(page.getByTestId("runbooks-error")).toBeVisible();
      expect(await described(page, '[data-testid="runbook-delete-confirm"]')).toContain(await page.getByTestId("runbooks-error").textContent());
      await page.unrouteAll({ behavior: "wait" });
    });
  }
});

for (const lang of ["en", "zh-CN"]) {
  test(`fe3-task-refusal-describes (${lang})`, async ({ page }) => {
    const s = await signInAsOwner(page.request);
    const dueAt = new Date(Date.now() + 86_400_000).toISOString();
    const r = await page.request.post("/api/tasks", { data: { agentId: "echo", title: `R385 ${lang} ${Date.now()}`, text: "x", dueAt }, headers: { [CSRF]: s.csrfToken } });
    expect(r.ok(), await r.text()).toBe(true);
    const { id } = (await r.json()) as { id: string };
    await page.route(`**/api/tasks/${id}/cancel`, (route) => route.fulfill({ status: 400, contentType: "application/json", body: JSON.stringify({ error: "no" }) }));
    await setLang(page, lang);
    await page.goto("/tasks");
    await expect(page.locator("html")).toHaveAttribute("lang", lang);
    const cancel = `[data-testid="task-row"][data-id="${id}"] [data-testid="task-cancel"]`;
    await page.locator(cancel).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("tasks-error")).toBeVisible();
    await expect(page.locator(cancel)).toBeFocused();
    expect(await described(page, cancel)).toContain(await page.getByTestId("tasks-error").textContent());
  });
}
