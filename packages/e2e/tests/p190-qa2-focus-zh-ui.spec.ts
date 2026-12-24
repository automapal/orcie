import { expect, test, type Page } from "@playwright/test";
import { ECHO_DM, signInAsOwner } from "./helpers";
import { ownServer } from "./own-server";

// #190 QA-2: the #858 switch focus and the #269 focus-after-Retry/Approve/Cancel/Delete, by keyboard at 390px in en and
// zh-CN (safety-switch-focus-ui covers #858 in English only; p269-retry-focus covers #269 in unit tests only). Tasks are
// stubbed at /api/tasks in the server's shape; an unsent post comes from aborting the first POST of a message.
// [automapal-orcie-fe]
const PHONE = { width: 390, height: 844 };
const LANGS = [
  ["en", { retry: "Retry", cancel: "Cancel", approve: "Approve" }],
  ["zh-CN", { retry: "重试", cancel: "取消", approve: "批准" }],
] as const;
const setLang = (page: Page, lang: string) => lang === "en" ? Promise.resolve()
  : page.addInitScript((l) => { try { localStorage.setItem("orcie.locale", l); } catch { /* none */ } }, lang);
const noSideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

const srv = ownServer("qa2-190-focus-zh-ui");
test.describe("#858 Safety switches keep focus in zh-CN at 390", () => {
  test.describe.configure({ mode: "serial" });
  test.beforeAll(async () => { await srv.setup(); });
  test.afterAll(async () => { await srv.teardown(); });
  for (const s of [{ sw: "safety-relaxed", confirm: "safety-confirm" }, { sw: "host-agents-switch", confirm: "host-agents-confirm" }]) {
    test(`${s.sw}: Space, Cancel, Turn on, Space off keep focus (zh-CN 390)`, async ({ page }) => {
      await page.context().addCookies((await srv.owner()).cookies);
      await page.setViewportSize(PHONE);
      await setLang(page, "zh-CN");
      await page.goto(`${srv.base()}/settings/safety`);
      await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
      const sw = page.getByTestId(s.sw);
      await expect(sw).not.toBeChecked();
      await sw.focus();
      await page.keyboard.press("Space");
      await expect(page.getByTestId(s.confirm)).toBeVisible();
      await expect(page.getByTestId(`${s.confirm}-no`)).toHaveText("取消");
      await page.getByTestId(`${s.confirm}-no`).focus();
      await page.keyboard.press("Enter");
      await expect(page.getByTestId(s.confirm)).toHaveCount(0);
      await expect(sw).toBeFocused();
      await page.keyboard.press("Space");
      await page.getByTestId(`${s.confirm}-yes`).focus();
      await page.keyboard.press("Enter");
      await expect(sw).toBeChecked();
      await expect(sw).toBeFocused();
      expect(await noSideways(page)).toBe(true);
      await page.keyboard.press("Space");
      await expect(sw).not.toBeChecked();
      await expect(sw).toBeFocused();
    });
  }
});

type T = { id: string; agentId: string; source: "user"; state: "queued" | "running" | "done" | "failed" | "blocked"; attempts: number; dueAt: string; createdAt: string; updatedAt: string; title: string; text: string; held: boolean; cancelled: boolean };
const NOW = "2026-12-23T10:00:00.000Z";
const task = (id: string, over: Partial<T>): T => ({ id, agentId: "agent_qa2", source: "user", state: "blocked", attempts: 1, dueAt: NOW, createdAt: NOW, updatedAt: NOW, title: `Task ${id}`, text: "", held: true, cancelled: false, ...over });

/** /api/tasks in the server's shape; each action changes the stored row, `refuse` answers the next action with a 409. */
async function mockTasks(page: Page) {
  const rows = new Map<string, T>([["task_a", task("task_a", {})], ["task_b", task("task_b", { held: false, state: "failed" })]]);
  const m = { refuse: false, drop: new Set<string>() };
  await page.route(/\/api\/tasks(\?.*)?$/, (r) => r.request().method() === "GET"
    ? r.fulfill({ json: { tasks: [...rows.values()].filter((x) => !m.drop.has(x.id)) } }) : r.fallback());
  await page.route(/\/api\/tasks\/[^/]+\/(approve|cancel|retry)$/, (r) => {
    const [, id, a] = /\/api\/tasks\/([^/]+)\/(\w+)$/.exec(new URL(r.request().url()).pathname)!;
    if (m.refuse) { m.refuse = false; return r.fulfill({ status: 409, json: { error: "task_state" } }); }
    const t = rows.get(id!)!;
    if (a === "approve") t.held = false;
    if (a === "cancel") t.cancelled = true;
    if (a === "retry") { t.cancelled = false; t.state = "queued"; t.attempts++; }
    return r.fulfill({ json: t });
  });
  return m;
}

for (const [lang, w] of LANGS) {
  test(`#269 Tasks: Approve, Retry, Cancel and a refusal keep focus by keyboard (${lang} 390)`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.setViewportSize(PHONE);
    await setLang(page, lang);
    const m = await mockTasks(page);
    await page.goto("/tasks");
    const row = (id: string) => page.locator(`[data-testid="task-row"][data-id="${id}"]`);
    const a = row("task_a");
    await expect(a.getByTestId("task-approve")).toHaveText(w.approve);
    // Approve: the button goes, focus goes to the row's first one left (Cancel).
    await a.getByTestId("task-approve").focus();
    await page.keyboard.press("Enter");
    await expect(a.getByTestId("task-approve")).toHaveCount(0);
    await expect(a.getByTestId("task-cancel")).toBeFocused();
    // Retry from the keyboard: still blocked → queued; Retry goes, focus to Cancel.
    await page.keyboard.press("Tab");
    await expect(a.getByTestId("task-retry")).toBeFocused();
    await expect(a.getByTestId("task-retry")).toHaveText(w.retry);
    await page.keyboard.press("Enter");
    await expect(a.getByTestId("task-retry")).toHaveCount(0);
    await expect(a.getByTestId("task-cancel")).toBeFocused();
    // Cancel: the row now offers Retry only, focus goes there.
    await expect(a.getByTestId("task-cancel")).toHaveText(w.cancel);
    await page.keyboard.press("Enter");
    await expect(a.getByTestId("task-retry")).toBeFocused();
    // A refusal keeps focus on the pressed button and says why.
    m.refuse = true;
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("tasks-error")).toBeVisible();
    await expect(a.getByTestId("task-retry")).toBeFocused();
    // A row that leaves the list after the action: focus goes to the heading.
    m.drop.add("task_b");
    await row("task_b").getByTestId("task-retry").focus();
    await page.keyboard.press("Enter");
    await expect(row("task_b")).toHaveCount(0);
    await expect(page.getByTestId("tasks-heading")).toBeFocused();
    expect(await noSideways(page)).toBe(true);
  });

  test(`#269 an unsent post: Retry keeps focus until sent, Delete goes to the composer (${lang} 390)`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.setViewportSize(PHONE);
    await setLang(page, lang);
    // State, not timing (it flaked under load): the row stays "failed" with Retry focused while a retry is in flight, so
    // a focus check right after Enter passed at once and the next Enter raced the first retry. Each step now waits for
    // its POST to be refused (or counted) before the test looks at focus or presses again.
    let abortNext = 0;
    let posts = 0;
    await page.route(/\/api\/conversations\/[^/]+\/messages$/, (r) => {
      if (r.request().method() !== "POST") return r.fallback();
      posts++;
      return abortNext > 0 ? (abortNext--, r.abort()) : r.fallback();
    });
    const pending = (text: string) => page.locator('[data-testid="pending-message"]', { hasText: text });
    /** Runs `act`, then waits until its POST (number `n`) has been refused. */
    const refused = async (n: number, act: () => Promise<void>) => {
      const failed = page.waitForEvent("requestfailed", (q) => q.method() === "POST" && /\/messages$/.test(q.url()));
      await act();
      await failed;
      expect(posts).toBe(n);
    };
    await page.goto(`/c/${ECHO_DM}`);
    const input = page.getByTestId("composer-input");
    const send = async (text: string) => { await input.focus(); await input.fill(text); await page.keyboard.press("Enter"); };
    const unsent = (text: string) => page.locator('[data-testid="pending-message"][data-state="failed"]', { hasText: text });

    // Retry that fails again: focus back on Retry; Retry that works: focus on the composer.
    abortNext = 2;
    const one = `qa2 retry ${lang} ${Date.now()}`;
    await refused(1, () => send(one));
    await expect(unsent(one).getByTestId("pending-retry")).toHaveText(w.retry);
    await unsent(one).getByTestId("pending-retry").focus();
    await refused(2, () => page.keyboard.press("Enter"));
    await expect(unsent(one).getByTestId("pending-retry")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect.poll(() => posts).toBe(3);
    await expect(pending(one)).toHaveCount(0);
    await expect(input).toBeFocused();

    // Delete: the post goes, focus on the composer.
    abortNext = 1;
    const two = `qa2 delete ${lang} ${Date.now()}`;
    await refused(4, () => send(two));
    await unsent(two).getByTestId("pending-delete").focus();
    await page.keyboard.press("Enter");
    await expect(pending(two)).toHaveCount(0);
    await expect(input).toBeFocused();
    expect(await noSideways(page)).toBe(true);
  });
}
