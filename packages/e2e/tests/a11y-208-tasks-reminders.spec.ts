import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #208 [automapal-orcie-fe]: Tasks and Reminders by keyboard at 1280 and 390, in English and 简体中文, while a request runs
// and after it ends. A refused Add left focus on the page (Add was disabled while busy), and "Cancel it" on a reminder dropped
// focus and could be pressed twice. Now: focus stays on the pressed button while it runs and after a refusal, a second press
// sends nothing, Escape is handled once (defaultPrevented), and load errors keep focus on the title. The API is mocked; each
// response is held until the test lets it go.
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
/** Whether the last Escape was handled by the page (true) or left for others (false). */
const escHandled = (page: Page) => page.evaluate(() => (window as unknown as { esc?: boolean }).esc);
/** A response the test lets go. */
function gate() { let open!: () => void; const p = new Promise<void>((r) => { open = r; }); return { p, open }; }

const iso = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
const task = (id: string, extra: Record<string, unknown>) => ({ id, agentId: "echo", source: "user", state: "queued", attempts: 0,
  dueAt: iso(60), createdAt: iso(-60), updatedAt: iso(-5), title: `task ${id}`, text: "", held: false, cancelled: false, ...extra });

for (const [w, h] of [[1280, 800], [390, 844]] as const) for (const zh of [false, true]) {
  const at = `${w}${zh ? " zh-CN" : ""}`;
  test.describe(at, () => {
    test.beforeEach(async ({ page }) => {
      await signInAsOwner(page.request);
      await page.setViewportSize({ width: w, height: h });
      if (zh) await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
      await page.addInitScript(() => { document.addEventListener("keydown", (e) => { if (e.key === "Escape") (window as unknown as { esc?: boolean }).esc = e.defaultPrevented; }); });
    });

    test(`#208 Tasks: load error, Add and row actions while busy, ${at}`, async ({ page }) => {
      const step = async (label: string) => { await axeClean(page, `${at} ${label}`); expect(await overflow(page), `${at} ${label}`).toBeLessThanOrEqual(0); };
      const s = { loadFail: true, addStatus: 400, adds: 0, actions: 0, hold: gate() };
      await page.route(/\/api\/tasks(\?|$)/, async (r) => {
        if (r.request().method() === "POST") { s.adds++; await s.hold.p; return r.fulfill({ status: s.addStatus, json: s.addStatus === 200 ? task("t9", {}) : { error: "refused" } }); }
        if (s.loadFail) return r.fulfill({ status: 500, json: { error: "x" } });
        return r.fulfill({ json: { tasks: [task("t1", { state: "blocked", attempts: 1, result: "needs a password" })] } });
      });
      await page.route(/\/api\/tasks\/[^/]+\/(approve|cancel|retry)$/, async (r) => { s.actions++; await s.hold.p; return r.fulfill({ status: 400, json: { error: "refused" } }); });

      await page.goto("/tasks");
      await expect(page.getByTestId("tasks-error")).toBeVisible();
      await expect.poll(() => focused(page)).toBe("tasks-heading");
      await step("load error");

      s.loadFail = false;
      await page.goto("/tasks");
      await expect(page.getByTestId("task-row")).toHaveCount(1);
      await page.getByTestId("task-add-open").focus(); await page.keyboard.press("Enter");
      await page.getByTestId("task-add-agent").selectOption("echo");
      await page.getByTestId("task-add-title").fill("a new task");

      // Add while busy: focus stays on Add, a second Enter and Escape do nothing.
      await page.getByTestId("task-add").focus(); await page.keyboard.press("Enter");
      await expect(page.getByTestId("task-add")).toHaveAttribute("aria-disabled", "true");
      expect(await focused(page)).toBe("task-add");
      await page.keyboard.press("Enter"); await page.keyboard.press("Escape");
      await expect(page.getByTestId("task-add-form")).toBeVisible();
      await step("adding");
      expect(s.adds).toBe(1);
      // Refused: the reason shows and focus is still on Add.
      s.hold.open();
      await expect(page.getByTestId("tasks-error")).toBeVisible();
      await expect(page.getByTestId("task-add")).toHaveAttribute("aria-disabled", "false");
      expect(await focused(page)).toBe("task-add");
      await step("add refused");

      // Escape in the form is handled once and puts focus on "Add a task".
      await page.getByTestId("task-add-title").focus(); await page.keyboard.press("Escape");
      expect(await escHandled(page)).toBe(true);
      await expect.poll(() => focused(page)).toBe("task-add-open");

      // Added: the form closes and focus is on "Add a task".
      s.hold = gate(); s.addStatus = 200;
      await page.keyboard.press("Enter");
      await page.getByTestId("task-add-agent").selectOption("echo");
      await page.getByTestId("task-add-title").fill("a new task");
      await page.getByTestId("task-add-title").focus(); await page.keyboard.press("Enter");
      await expect(page.getByTestId("task-add")).toHaveAttribute("aria-disabled", "true");
      expect(await focused(page)).toBe("task-add-title");
      s.hold.open();
      await expect(page.getByTestId("task-add-form")).toHaveCount(0);
      await expect.poll(() => focused(page)).toBe("task-add-open");

      // Retry while busy: focus stays on it, Cancel sends nothing; refused, focus is still on Retry.
      s.hold = gate();
      const t1 = page.locator('[data-testid="task-row"][data-id="t1"]');
      await t1.getByTestId("task-retry").focus(); await page.keyboard.press("Enter");
      await expect(t1.getByTestId("task-retry")).toHaveAttribute("aria-disabled", "true");
      expect(await focused(page)).toBe("task-retry@t1");
      await page.keyboard.press("Enter");
      await t1.getByTestId("task-cancel").dispatchEvent("click"); // a click that doesn't move focus
      await step("action running");
      expect(s.actions).toBe(1);
      s.hold.open();
      await expect(page.getByTestId("tasks-error")).toBeVisible();
      await expect.poll(() => focused(page)).toBe("task-retry@t1");
      await step("action refused");
    });

    test(`#208 Reminders: load error, Cancel it while busy, refused and done, ${at}`, async ({ page }) => {
      const step = async (label: string) => { await axeClean(page, `${at} ${label}`); expect(await overflow(page), `${at} ${label}`).toBeLessThanOrEqual(0); };
      const s = { loadFail: true, refuse: true, cancels: 0, hold: gate() };
      let list = ["r1", "r2"].map((id) => ({ id, agentId: "echo", note: `note ${id}`, dueAt: iso(90), createdAt: iso(-60), state: "pending" }));
      await page.route(/\/api\/reminders(\?|$)/, (r) => s.loadFail ? r.fulfill({ status: 500, json: { error: "x" } }) : r.fulfill({ json: { reminders: list } }));
      await page.route(/\/api\/promises(\?|$)/, (r) => r.fulfill({ json: { promises: [] } }));
      await page.route(/\/api\/reminders\/[^/?]+$/, async (r) => {
        s.cancels++; await s.hold.p;
        if (s.refuse) return r.fulfill({ status: 404, json: { error: "not_found" } });
        const id = new URL(r.request().url()).pathname.split("/").pop();
        list = list.filter((x) => x.id !== id);
        return r.fulfill({ json: { ok: true } });
      });

      await page.goto("/reminders");
      await expect(page.getByTestId("plans-error")).toBeVisible();
      await expect.poll(() => focused(page)).toBe("reminders-title");
      await step("load error");

      s.loadFail = false;
      await page.goto("/reminders");
      await expect(page.getByTestId("reminder-row")).toHaveCount(2);
      const r2 = page.locator('[data-testid="reminder-row"][data-id="r2"]');
      // Escape on the question is handled once, back on Cancel….
      await r2.getByTestId("reminder-cancel").focus(); await page.keyboard.press("Enter");
      await expect.poll(() => focused(page)).toBe("reminder-cancel-confirm@r2");
      await page.keyboard.press("Escape");
      expect(await escHandled(page)).toBe(true);
      await expect.poll(() => focused(page)).toBe("reminder-cancel@r2");

      // Cancel it while busy: the question stays, focus stays on it; Enter, Escape and Keep do nothing.
      await page.keyboard.press("Enter");
      await expect.poll(() => focused(page)).toBe("reminder-cancel-confirm@r2");
      await page.keyboard.press("Enter");
      await expect(r2.getByTestId("reminder-cancel-confirm")).toHaveAttribute("aria-disabled", "true");
      await page.keyboard.press("Enter"); await page.keyboard.press("Escape");
      await r2.getByTestId("reminder-cancel-keep").dispatchEvent("click");
      expect(await focused(page)).toBe("reminder-cancel-confirm@r2");
      await step("cancelling");
      expect(s.cancels).toBe(1);
      // Refused: back on the row's Cancel….
      s.hold.open();
      await expect(page.getByTestId("plans-error")).toBeVisible();
      await expect.poll(() => focused(page)).toBe("reminder-cancel@r2");
      await step("cancel refused");

      // Done: the row goes, focus on the title.
      s.hold = gate(); s.refuse = false;
      await page.keyboard.press("Enter"); await page.keyboard.press("Enter");
      await expect(r2.getByTestId("reminder-cancel-confirm")).toHaveAttribute("aria-disabled", "true");
      expect(await focused(page)).toBe("reminder-cancel-confirm@r2");
      s.hold.open();
      await expect(page.getByTestId("reminder-row")).toHaveCount(1);
      await expect.poll(() => focused(page)).toBe("reminders-title");
      await step("cancelled");
    });
  });
}
