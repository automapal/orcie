import { expect, test, type Page } from "@playwright/test";
import { serviceToken, signInAsOwner } from "./helpers";

// Next 2 a11y, the Agents overview. An axe-core run (WCAG 2.0/2.1/2.2 A/AA + best-practice) over the page, with the model
// confirmation closed and open, found one rule in en and zh-CN at 390 and 1280: definition-list (the sparkline sat inside the
// usage <dl>). With that fixed it finds 0. This spec locks in the fix and the keyboard path: each row is an h2, the usage <dl>
// holds only dt/dd groups, Tab goes from the page's lead line to the agent's model picker → Save → Cancel, Cancel and Save put the focus back on the
// picker, and nothing scrolls sideways. [automapal-orcie-fe]

const days = Array.from({ length: 7 }, (_, i) => ({ day: `2026-12-${10 + i}`, pricedTokens: i * 1000 }));
async function focused(page: Page): Promise<string> {
  return page.evaluate(() => {
    const e = document.activeElement as HTMLElement | null;
    return e?.getAttribute("data-testid") ?? e?.textContent?.trim() ?? "(none)";
  });
}
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

for (const loc of ["en", "zh-CN"] as const) for (const w of [390, 1280]) {
  test(`Agents overview by keyboard in ${loc} at ${w}`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: 844 });
    await signInAsOwner(page.request);
    const seeded = await page.request.post("/api/test/seed-agent", { data: { name: `OvA11y ${Date.now().toString(36)}`, providerId: "claude", model: "sonnet" }, headers: { authorization: `Bearer ${serviceToken()}` } });
    expect(seeded.status()).toBe(201);
    const { id } = await seeded.json() as { id: string };
    await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), loc);
    // The seeded agent has the most use, so it is the first row; "gone" is a retired row with usage only.
    await page.route("**/api/usage?*", (r) => r.fulfill({ json: { range: "7d", since: "2026-12-01", pricesDate: "2026-12-14", people: [], pairs: [],
      agents: [{ key: id, name: "x", turns: 5, inputTokens: 5000000, outputTokens: 900, estTurns: 0, daily: days },
        { key: "gone", name: "gone-agent", turns: 3, inputTokens: 100, outputTokens: 50, estTurns: 0 }] } }));
    await page.route("**/api/agents/activity*", (r) => r.fulfill({ json: { agents: [{ agentId: id, name: "x", retired: false, messages: 12, turns: 4, actions: 9, tasksDone: 3, prsLinked: null, replyTurns: 4, noReplyTurns: 1, noReplyRate: 0.25, agentOnlyRuns: 2 }] } }));
    await page.goto("/agents");
    const ov = page.getByTestId("agents-overview");
    const row = page.getByTestId(`overview-row-${id}`);
    await expect(row.getByTestId("overview-spark")).toBeVisible();
    await expect(page.getByTestId("overview-row-gone")).toBeVisible();

    // Each row is a heading under the page's h1; the usage <dl> holds only dt/dd groups, the sparkline beside it.
    await expect(ov.getByRole("heading", { level: 1 })).toHaveCount(1);
    await expect(row.getByRole("heading", { level: 2 })).toHaveText(/^OvA11y /);
    await expect(page.getByTestId("overview-row-gone").getByRole("heading", { level: 2 })).toHaveText("gone-agent");
    const dl = await row.getByTestId(`overview-usage-${id}`).evaluate((d) => ({
      groups: Array.from(d.children).map((c) => `${c.tagName}:${Array.from(c.children).map((x) => x.tagName).join("+")}`),
      spark: d.querySelector('[data-testid="overview-spark"]') !== null,
    }));
    expect(dl).toEqual({ groups: ["DIV:DT+DD", "DIV:DT+DD", "DIV:DT+DD"], spark: false });

    // Tab: the lead line → the first row's model picker; a change shows Save then Cancel; Cancel puts the focus back on the picker.
    const pick = row.getByTestId(`overview-model-${id}`);
    await expect(pick).toBeEnabled();
    // A click on the page's lead line starts the Tab order there (at 390 that is after Back; at 1280 there is no Back).
    await ov.locator(".page-lead").click();
    await page.keyboard.press("Tab");
    expect(await focused(page)).toBe(`overview-model-${id}`);
    await pick.selectOption("claude/opus");
    await page.keyboard.press("Tab");
    expect(await focused(page)).toBe(`overview-save-${id}`);
    await page.keyboard.press("Tab");
    expect(await focused(page)).toBe(`overview-cancel-${id}`); // [automapal-orcie-fe-3] Cancel has its own testid since lead #373.
    await page.keyboard.press("Enter");
    await expect(row.getByTestId(`overview-confirm-${id}`)).toBeHidden();
    await expect(pick).toHaveValue("claude/sonnet");
    await expect.poll(() => focused(page)).toBe(`overview-model-${id}`);

    // Save by keyboard stores the model and also puts the focus back on the picker.
    await pick.selectOption("claude/opus");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect(row.getByTestId(`overview-confirm-${id}`)).toBeHidden();
    await expect.poll(() => focused(page)).toBe(`overview-model-${id}`);
    await expect(pick).toHaveValue("claude/opus");
    expect(await sideways(page)).toBe(0);
  });
}
