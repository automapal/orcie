import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #232 [automapal-orcie-fe-4]: the Reminders page at 1280 and 390, in English and 简体中文, beyond what #948 covered (one agent,
// the first Cancel question): everyone's list with agent names, overdue rows, finished rows, the empty lists, a refused cancel, and
// a cancel that goes through. /api/reminders and /api/promises are mocked so every state shows.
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
const LONG = "check https://example.com/a/very/long/path/that/does/not/break/on/its/own/at/all/" + "x".repeat(60);
async function mock(page: Page, s: { empty: boolean; refuse: boolean }) {
  let reminders = [
    { id: "r1", agentId: "echo", note: LONG, dueAt: iso(90), createdAt: iso(-10), state: "pending" },
    { id: "r2", agentId: "echo", note: "look at the docs", dueAt: iso(2000), createdAt: iso(-10), state: "pending" },
    { id: "r3", agentId: "echo", note: "said hello", dueAt: iso(-60), createdAt: iso(-120), state: "fired", endedAt: iso(-60) },
  ];
  const promises = [
    { id: "p1", agentId: "echo", text: "send the notes", dueAt: iso(-60), createdAt: iso(-200), state: "open", overdue: true },
    { id: "p2", agentId: "echo", text: "tidy the docs", createdAt: iso(-200), state: "open", overdue: false },
    { id: "p3", agentId: "echo", text: "wrote the plan", createdAt: iso(-400), state: "done", endedAt: iso(-30) },
  ];
  await page.route(/\/api\/reminders(\?|$)/, (r) => {
    const all = new URL(r.request().url()).searchParams.get("state") === "all";
    return r.fulfill({ json: { reminders: s.empty ? [] : reminders.filter((x) => all || x.state === "pending") } });
  });
  await page.route(/\/api\/promises(\?|$)/, (r) => {
    const all = new URL(r.request().url()).searchParams.get("state") === "all";
    return r.fulfill({ json: { promises: s.empty ? [] : promises.filter((x) => all || x.state === "open") } });
  });
  await page.route(/\/api\/reminders\/[^/?]+$/, (r) => {
    if (s.refuse) return r.fulfill({ status: 404, json: { error: "not found" } });
    const id = new URL(r.request().url()).pathname.split("/").pop();
    reminders = reminders.map((x) => (x.id === id ? { ...x, state: "cancelled", endedAt: iso(0) } : x));
    return r.fulfill({ status: 204 });
  });
}

for (const [w, h] of [[1280, 800], [390, 844]] as const) for (const zh of [false, true]) {
  const at = `${w}${zh ? " zh-CN" : ""}`;
  test(`#232 Reminders page by keyboard, ${at}`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width: w, height: h });
    if (zh) await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
    const s = { empty: true, refuse: false };
    await mock(page, s);
    const step = async (label: string) => { await axeClean(page, `${at} ${label}`); expect(await overflow(page), `${at} ${label}`).toBeLessThanOrEqual(0); };

    // Nothing waiting, then nothing at all.
    await page.goto("/reminders");
    await expect(page.getByTestId("reminders-empty")).toBeVisible();
    await expect(page.getByTestId("promises-empty")).toBeVisible();
    await expect(page.getByTestId("reminders-title")).toBeFocused();
    await step("empty");
    await page.getByTestId("plans-all").focus(); await page.keyboard.press("Space");
    await expect(page.getByTestId("plans-all")).toBeChecked();
    await step("empty all");

    // Everyone's list: agent names, an overdue promise, a long unbroken note.
    s.empty = false;
    await page.goto("/reminders");
    await expect(page.getByTestId("reminder-row")).toHaveCount(2);
    await expect(page.getByTestId("overdue-count")).toBeVisible();
    await step("open");

    // A refused cancel: the reason is announced, focus goes back to the row's Cancel….
    s.refuse = true;
    const r1 = page.locator('[data-testid="reminder-row"][data-id="r1"]');
    await r1.getByTestId("reminder-cancel").focus(); await page.keyboard.press("Enter");
    await expect.poll(() => focused(page)).toBe("reminder-cancel-confirm@r1");
    await step("confirm");
    await page.keyboard.press("Escape");
    await expect.poll(() => focused(page)).toBe("reminder-cancel@r1");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("plans-error")).toBeVisible();
    await expect.poll(() => focused(page)).toBe("reminder-cancel@r1");
    await step("refused");

    // A cancel that goes through: the row goes, focus lands on the title.
    s.refuse = false;
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await expect(r1).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("reminders-title");
    await expect(page.getByTestId("plans-error")).toHaveCount(0);

    // Finished ones too: done, fired and cancelled rows read at 4.5:1 (axe checks the faded text).
    await page.getByTestId("plans-all").focus(); await page.keyboard.press("Space");
    await expect(page.locator('[data-testid="reminder-row"][data-state="cancelled"]')).toHaveCount(1);
    await expect(page.locator('[data-testid="promise-row"][data-state="done"]')).toHaveCount(1);
    await step("finished");

    // One agent from the filter, by keyboard.
    await page.getByTestId("plans-agent").selectOption("echo");
    await expect(page).toHaveURL(/\/reminders\/echo$/);
    await expect(page.getByTestId("reminder-row").first()).toBeVisible();
    await step("one agent");
  });
}
