import { expect, test, type Page } from "@playwright/test";
import { CSRF, signInAsOwner } from "./helpers";

// Audit log a11y pass (lead #346) [automapal-orcie-fe-4]. An axe-core 4.x run (wcag2a/aa, wcag21a/aa, wcag22aa, best-practice) by hand on
// /audit in en and zh-CN at 390 and 1280 found one rule, aria-allowed-attr: the Changes / Tool calls tabs carried aria-pressed, which
// role=tab does not allow. By keyboard, the tabs had no arrow keys and no tabpanel. Load older was disabled while it loaded, which
// drops focus to the page. Back on a phone left focus on <body>. The repo has no axe, so this spec locks in the fixed facts at 390:
// ARIA tab attributes, and focus on a control (or the first new row) after each action.

const LANGS = [["en", { changes: "Changes", calls: "Tool calls", title: "Audit log", show: "Show" }], ["zh-CN", { changes: "更改", calls: "工具调用", title: "审计日志", show: "显示" }]] as const;
const setLang = (page: Page, lang: string) => page.addInitScript((l) => { try { localStorage.setItem("orcie.locale", l); } catch { /* none */ } }, lang);
const focused = (page: Page) => page.evaluate(() => {
  const el = document.activeElement as HTMLElement | null;
  return el && el !== document.body ? (el.getAttribute("data-testid") ?? el.tagName.toLowerCase()) : "body";
});

test.beforeAll(async ({ request }) => {
  // More than one page (100) of room changes, so Load older shows under the Rooms filter.
  const s = await signInAsOwner(request);
  const r = await request.post("/api/rooms", { data: { title: "audit a11y room", agentIds: ["echo"] }, headers: { [CSRF]: s.csrfToken } });
  expect(r.ok(), await r.text()).toBe(true);
  const { id } = (await r.json()) as { id: string };
  for (let i = 0; i < 101; i++) {
    const p = await request.patch(`/api/rooms/${id}`, { data: { title: `audit a11y room ${i}` }, headers: { [CSRF]: s.csrfToken } });
    expect(p.ok(), await p.text()).toBe(true);
  }
});

for (const [lang, words] of LANGS) {
  test(`Audit log in ${lang} at 390: ARIA tabs, and focus stays on a control after each action`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await signInAsOwner(page.request);
    await setLang(page, lang);
    await page.goto("/audit");
    await expect(page.locator("html")).toHaveAttribute("lang", lang);
    await expect(page.getByTestId("audit-row").first()).toBeVisible();
    // The page opens with focus on its title.
    await expect.poll(() => focused(page)).toBe("audit-title");

    // Tabs: no aria-pressed (axe aria-allowed-attr), one tab in the Tab order, and a tabpanel labelled by the selected tab.
    const changes = page.getByRole("tab", { name: words.changes });
    const calls = page.getByRole("tab", { name: words.calls });
    for (const t of [changes, calls]) await expect(t).not.toHaveAttribute("aria-pressed", /.*/);
    await expect(changes).toHaveAttribute("tabindex", "0");
    await expect(calls).toHaveAttribute("tabindex", "-1");
    const panel = page.getByRole("tabpanel");
    await expect(panel).toHaveAttribute("aria-labelledby", (await changes.getAttribute("id"))!);
    await changes.focus();
    await page.keyboard.press("ArrowRight");
    await expect(calls).toBeFocused();
    await expect(calls).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("activity-feed")).toBeVisible();
    await expect(panel).toHaveAttribute("aria-labelledby", (await calls.getAttribute("id"))!);
    await page.keyboard.press("ArrowLeft");
    await expect(changes).toBeFocused();
    await expect(changes).toHaveAttribute("aria-selected", "true");

    // A filter reloads the list but leaves focus on the filter, which shows it is on.
    // PR 136 / #480 [automapal-orcie-fe-2]: one Show drop-down, named by its label.
    const show = page.getByRole("combobox", { name: words.show });
    await expect(show).toHaveAttribute("data-testid", "audit-filter");
    await show.focus();
    await show.selectOption("room.");
    await expect(show).toHaveValue("room.");
    await expect(show).toBeFocused();

    // Load older: focus stays on the button while there is more, and goes to the first new row once the button is gone.
    const more = page.getByTestId("audit-more");
    await expect(more).toBeVisible();
    for (let i = 0; i < 20 && (await more.count()); i++) {
      const before = await page.getByTestId("audit-row").count();
      await more.focus();
      await page.keyboard.press("Enter");
      await expect.poll(() => page.getByTestId("audit-row").count()).toBeGreaterThan(before);
      if (await more.count()) await expect(more).toBeFocused();
      else await expect(page.getByTestId("audit-row").nth(before)).toBeFocused();
    }
    await expect(more).toHaveCount(0);

    // Back (a phone only) returns focus to the sidebar row that opens the Audit log, not the page body.
    await page.getByTestId("back").focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByTestId("open-audit")).toBeFocused();
    await expect(page.getByTestId("open-audit")).toContainText(words.title);
  });
}
