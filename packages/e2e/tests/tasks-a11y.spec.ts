import { expect, test, type Page } from "@playwright/test";
import { CSRF, signInAsOwner } from "./helpers";

// Tasks a11y pass (lead #341) [automapal-orcie-fe-4]. An axe-core 4.x run (wcag2a/aa, wcag21a/aa, wcag22aa, best-practice) by hand on
// /tasks in en and zh-CN at 390 and 1280 found two rules: color-contrast on ended (done or cancelled) rows, whose whole row was faded to
// opacity .6 so the small lines read #a3a3a3 on white (2.52:1), and label-content-name-mismatch on the sidebar's "Needs you" row, whose
// aria-label "Needs you, 4 waiting" did not contain its visible text "Needs you4" (fixed on main by #919). The repo has no axe, so
// these specs lock in the fixed facts: an ended row's text meets 4.5:1, and the keyboard path (open, Escape, add, Cancel, Retry, filter) leaves focus on a control.

const LANGS = [["en", { cancel: "Cancel", retry: "Retry", add: "Add a task" }], ["zh-CN", { cancel: "取消", retry: "重试", add: "添加任务" }]] as const;
const setLang = (page: Page, lang: string) => page.addInitScript((l) => { try { localStorage.setItem("orcie.locale", l); } catch { /* none */ } }, lang);

/** The contrast of an element's text against the page, counting every ancestor's opacity (what axe measures). */
const contrast = (page: Page, sel: string) => page.locator(sel).first().evaluate((el) => {
  const rgb = (c: string) => (c.match(/[\d.]+/g) ?? []).map(Number);
  const lum = ([r, g, b]: number[]) => { const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r!) + 0.7152 * f(g!) + 0.0722 * f(b!); };
  let alpha = 1;
  for (let e: Element | null = el; e; e = e.parentElement) alpha *= Number(getComputedStyle(e).opacity);
  const fg = rgb(getComputedStyle(el).color), bg = rgb(getComputedStyle(document.body).backgroundColor);
  const mixed = fg.slice(0, 3).map((v, i) => v * alpha * (fg[3] ?? 1) + bg[i]! * (1 - alpha * (fg[3] ?? 1)));
  const [a, b] = [lum(mixed), lum(bg)].sort((x, y) => y - x);
  return (a! + 0.05) / (b! + 0.05);
});

for (const [lang, words] of LANGS) for (const width of [390, 1280]) for (const scheme of ["light", "dark"] as const) {
  test(`Tasks in ${lang} at ${width} (${scheme}): ended rows meet 4.5:1 and focus stays on a control through the keyboard path`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ colorScheme: scheme });
    const s = await signInAsOwner(page.request);
    const tag = `${lang} ${width} ${scheme} ${Date.now()}`;
    const dueAt = new Date(Date.now() + 86_400_000).toISOString();
    const post = async (data: object) => { const r = await page.request.post("/api/tasks", { data, headers: { [CSRF]: s.csrfToken } }); expect(r.ok(), await r.text()).toBe(true); return (await r.json()) as { id: string }; };
    const queued = await post({ agentId: "echo", title: `Q ${tag}`, text: "later", dueAt });
    const ended = await post({ agentId: "echo", title: `C ${tag}`, text: "to cancel", dueAt });
    expect((await page.request.post(`/api/tasks/${ended.id}/cancel`, { data: {}, headers: { [CSRF]: s.csrfToken } })).ok()).toBe(true);
    await setLang(page, lang);
    await page.goto("/tasks");
    await expect(page.locator("html")).toHaveAttribute("lang", lang);

    const endedRow = `[data-testid="task-row"][data-id="${ended.id}"]`;
    await expect(page.locator(endedRow)).toHaveClass(/ended/);
    for (const part of ["b", "small", ".task-text"]) expect(await contrast(page, `${endedRow} .plans-text ${part}`), `${part} on an ended row`).toBeGreaterThanOrEqual(4.5);
    expect(await contrast(page, `${endedRow} [data-testid="task-retry"]`), "Retry on an ended row").toBeGreaterThanOrEqual(4.5);

    const focused = () => page.evaluate(() => document.activeElement?.getAttribute("data-testid") ?? document.activeElement?.tagName);
    // Open the add form from the keyboard: focus goes to its first field; Escape closes it and returns to the opener.
    await page.getByTestId("task-add-open").focus();
    await page.keyboard.press("Enter");
    await expect.poll(focused).toBe("task-add-agent");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("task-add-open")).toBeFocused();
    // Add one with keys only: the form closes and focus is back on "Add a task", not the page.
    await page.keyboard.press("Enter");
    await expect.poll(focused).toBe("task-add-agent");
    await page.getByTestId("task-add-agent").selectOption("echo");
    await page.keyboard.press("Tab"); await page.keyboard.type(`K ${tag}`);
    await page.keyboard.press("Tab"); await page.keyboard.type("typed");
    await page.keyboard.press("Tab"); await expect(page.getByTestId("task-add")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("task-row").filter({ hasText: `K ${tag}` })).toBeVisible();
    await expect(page.getByTestId("task-add-open")).toBeFocused();
    await expect(page.getByTestId("task-add-open")).toHaveText(words.add);
    // Cancel hides itself, so focus moves to the same row's Retry; Retry moves it back to Cancel.
    const row = page.locator(`[data-testid="task-row"][data-id="${queued.id}"]`);
    await row.getByTestId("task-cancel").focus();
    await page.keyboard.press("Enter");
    await expect(row.getByTestId("task-retry")).toBeFocused();
    await expect(row.getByTestId("task-retry")).toHaveText(words.retry);
    await page.keyboard.press("Enter");
    await expect(row.getByTestId("task-cancel")).toBeFocused();
    await expect(row.getByTestId("task-cancel")).toHaveText(words.cancel);
    // A filter change reloads the list but leaves focus on the filter.
    await page.getByTestId("tasks-state").focus();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByTestId("tasks-state")).toBeFocused();
  });
}
