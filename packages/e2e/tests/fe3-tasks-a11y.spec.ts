import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { CSRF, raw, serviceToken, signInAsOwner } from "./helpers";

// Tasks + Reminders a11y [automapal-orcie-fe-3]: both pages at 1280 and 390, in English and 简体中文, by keyboard.
// The repo has no axe-core. If ORCIE_AXE names an axe.min.js file, each step is also checked with axe (WCAG 2.2 AA plus best
// practice) and must have 0 violations.
test.use({ bypassCSP: true });
const AXE = process.env.ORCIE_AXE && existsSync(process.env.ORCIE_AXE) ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
async function axeClean(page: Page, label: string) {
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
    // The sidebar's Needs button (label-content-name-mismatch in English) is fixed by #919, not here.
    const r = await w.axe.run({ exclude: [['[data-testid="open-needs"]']] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  });
  expect(v, label).toEqual([]);
}
const focused = (page: Page) => page.evaluate(() => { const e = document.activeElement as HTMLElement | null; return e?.dataset.testid ?? e?.tagName.toLowerCase(); });
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const control = (method: string, route: string, body?: unknown) => raw(method, route, { authorization: `Bearer ${serviceToken()}` }, body === undefined ? undefined : JSON.stringify(body));
const tag = Math.random().toString(36).slice(2, 7);

let agentId = "";
test.beforeAll(async ({ request }) => {
  const s = await signInAsOwner(request);
  const headers = { [CSRF]: s.csrfToken };
  const a = (await (await request.post("/api/agents", { data: { name: `tasks-a11y-${tag}`, providerId: "fake" }, headers })).json()) as { id: string; dmId: string };
  agentId = a.id;
  for (const title of [`write the launch notes with a long title that wraps ${tag}`, `check the build ${tag}`]) {
    const r = await request.post("/api/tasks", { data: { agentId, title, text: `details for ${title}` }, headers });
    expect(r.ok(), await r.text()).toBe(true);
  }
  expect((await control("POST", "/api/test/script", { replies: [{ text: "noted", tools: [
    { name: "remind_me", args: { in: "2h", note: `look at the build ${tag}` } },
    { name: "remind_me", args: { in: "3h", note: `look at the docs ${tag}` } },
    { name: "promise_add", args: { text: `send the notes ${tag}`, due: new Date(Date.now() - 3600_000).toISOString() } },
  ] }] })).status).toBe(200);
  await request.post(`/api/conversations/${a.dmId}/messages`, { data: { text: "plan your day", clientMessageId: `t11y-${tag}` }, headers });
  await expect.poll(async () => ((await (await request.get(`/api/reminders?agentId=${agentId}`)).json()) as { reminders: unknown[] }).reminders.length, { timeout: 10_000 }).toBe(2);
});

for (const [width, height] of [[1280, 800], [390, 844]] as const) for (const locale of ["en", "zh-CN"] as const) {
  test(`tasks page (${width}, ${locale})`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await signInAsOwner(page.request);
    await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), locale);
    await page.goto("/tasks");
    await expect(page.getByTestId("task-row").filter({ hasText: tag })).toHaveCount(2);
    await axeClean(page, "tasks");
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await expect(page.getByTestId("tasks-heading")).toBeFocused();

    // Add form by keyboard: opens with focus on its first field, Escape closes it onto the button that opened it.
    await page.getByTestId("task-add-open").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("task-add-agent")).toBeFocused();
    await axeClean(page, "tasks add form");
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("task-add-form")).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("task-add-open");
  });

  test(`reminders page (${width}, ${locale})`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await signInAsOwner(page.request);
    await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), locale);
    await page.goto(`/reminders/${agentId}`);
    await expect(page.getByTestId("reminder-row")).toHaveCount(2);
    await axeClean(page, "reminders");
    expect(await overflow(page)).toBeLessThanOrEqual(0);
    await expect(page.getByTestId("reminders-title")).toBeFocused();

    // Cancel asks first: focus moves onto the question's buttons, Keep puts it back on Cancel.
    const row = page.getByTestId("reminder-row").first();
    await row.getByTestId("reminder-cancel").focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => focused(page)).toBe("reminder-cancel-confirm");
    await axeClean(page, "reminders confirm");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect.poll(() => focused(page)).toBe("reminder-cancel");
  });
}
