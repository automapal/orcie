import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #232 [automapal-orcie-fe-4]: the Tasks page at 1280 and 390, in English and 简体中文, in the states #944 and #948 don't reach with
// real tasks: held (Approve), running, failed and blocked rows with results and attempts, the empty list, a refused action and a
// filled add form. /api/tasks is mocked so every state shows.
// If ORCIE_AXE names an axe.min.js file, each step is checked with axe (WCAG 2.2 AA plus best practice) and must have 0 violations.
test.use({ bypassCSP: true });
const AXE = process.env.ORCIE_AXE && existsSync(process.env.ORCIE_AXE) ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
async function axeClean(page: Page, label: string) {
  if (!AXE) return;
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))));
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
    // The sidebar's Needs button (label-content-name-mismatch in English) is fixed by #919, not here.
    const r = await w.axe.run({ exclude: [['[data-testid="open-needs"]']] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  });
  expect(v, label).toEqual([]);
}
const focused = (page: Page) => page.evaluate(() => {
  const e = document.activeElement as HTMLElement | null;
  const row = e?.closest("[data-id]")?.getAttribute("data-id");
  return `${e?.dataset.testid ?? e?.tagName.toLowerCase()}${row ? "@" + row : ""}`;
});
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

const now = Date.now();
const iso = (m: number) => new Date(now + m * 60_000).toISOString();
const LONG = "https://example.com/a/very/long/path/that/does/not/break/on/its/own/" + "x".repeat(60);
type Task = Record<string, unknown> & { id: string };
const base = (id: string, extra: Record<string, unknown>): Task => ({ id, agentId: "echo", source: "user", state: "queued", attempts: 0,
  dueAt: iso(60), createdAt: iso(-60), updatedAt: iso(-5), title: `task ${id}`, text: "", held: false, cancelled: false, ...extra });
async function mock(page: Page, s: { empty: boolean; refuse: boolean }) {
  let tasks: Task[] = [
    base("t1", { held: true, title: "a held task from a web page", text: LONG }),
    base("t2", { state: "running", attempts: 1, title: "running now" }),
    base("t3", { state: "failed", attempts: 3, title: "failed three times", result: `the build broke: ${LONG}` }),
    base("t4", { state: "blocked", attempts: 1, title: "waiting on the owner", result: "needs a password" }),
    base("t5", { state: "done", attempts: 1, title: "finished", result: "all good" }),
  ];
  await page.route(/\/api\/tasks(\?|$)/, (r) => {
    if (r.request().method() === "POST") return r.fulfill({ json: base("t9", { title: "new" }) });
    const st = new URL(r.request().url()).searchParams.get("state");
    return r.fulfill({ json: { tasks: s.empty ? [] : tasks.filter((x) => !st || x.state === st) } });
  });
  await page.route(/\/api\/tasks\/[^/]+\/(approve|cancel|retry)$/, (r) => {
    if (s.refuse) return r.fulfill({ status: 400, json: { error: "refused" } });
    const [, , , id, action] = new URL(r.request().url()).pathname.split("/");
    tasks = tasks.map((x) => (x.id !== id ? x : action === "approve" ? { ...x, held: false } : action === "cancel" ? { ...x, cancelled: true } : { ...x, cancelled: false, state: "queued" }));
    return r.fulfill({ json: tasks.find((x) => x.id === id) });
  });
}

for (const [w, h] of [[1280, 800], [390, 844]] as const) for (const zh of [false, true]) {
  const at = `${w}${zh ? " zh-CN" : ""}`;
  test(`#232 Tasks page states by keyboard, ${at}`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width: w, height: h });
    if (zh) await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
    const s = { empty: true, refuse: false };
    await mock(page, s);
    const step = async (label: string) => { await axeClean(page, `${at} ${label}`); expect(await overflow(page), `${at} ${label}`).toBeLessThanOrEqual(0); };

    await page.goto("/tasks");
    await expect(page.getByTestId("tasks-empty")).toBeVisible();
    await step("empty");

    s.empty = false;
    await page.goto("/tasks");
    await expect(page.getByTestId("task-row")).toHaveCount(5);
    await expect(page.getByTestId("tasks-heading")).toBeFocused();
    await step("every state");

    // A refused Approve: the reason is announced and focus stays on Approve.
    s.refuse = true;
    const t1 = page.locator('[data-testid="task-row"][data-id="t1"]');
    await t1.getByTestId("task-approve").focus(); await page.keyboard.press("Enter");
    await expect(page.getByTestId("tasks-error")).toBeVisible();
    await expect.poll(() => focused(page)).toBe("task-approve@t1");
    await step("refused");

    // Approve goes through: the button goes, focus moves to the row's Cancel.
    s.refuse = false;
    await page.keyboard.press("Enter");
    await expect(t1.getByTestId("task-approve")).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("task-cancel@t1");
    // Blocked shows Cancel and Retry; Retry queues it, focus moves to its Cancel.
    const t4 = page.locator('[data-testid="task-row"][data-id="t4"]');
    await t4.getByTestId("task-retry").focus(); await page.keyboard.press("Enter");
    await expect(t4).toHaveAttribute("data-state", "queued");
    await expect.poll(() => focused(page)).toBe("task-cancel@t4");
    await step("after actions");

    // A filled add form with a long title and text.
    await page.getByTestId("task-add-open").focus(); await page.keyboard.press("Enter");
    await expect.poll(() => focused(page)).toBe("task-add-agent");
    await page.getByTestId("task-add-agent").selectOption("echo");
    await page.getByTestId("task-add-title").fill(LONG.slice(0, 100));
    await page.getByTestId("task-add-text").fill(LONG);
    await step("add form filled");
    await page.getByTestId("task-add-title").focus(); await page.keyboard.press("Escape");
    await expect.poll(() => focused(page)).toBe("task-add-open");

    // The Show filter, by keyboard: failed only.
    await page.getByTestId("tasks-state").selectOption("failed");
    await expect(page.getByTestId("task-row")).toHaveCount(1);
    await step("failed only");
  });
}
