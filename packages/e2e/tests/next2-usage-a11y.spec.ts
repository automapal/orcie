import { expect, test, type Locator, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// Next 2 a11y, Settings → Usage. An axe-core run (WCAG 2.0/2.1/2.2 A/AA + best-practice) over the section, with rows closed
// and opened, found 0 violations in en and zh-CN at 390 and 1280, with no sideways scroll. This spec locks in the keyboard
// path: the range is one radio group with one tab stop, the arrow keys move the choice and the focus, and Tab goes from the
// chosen range on to the rows' name buttons, which open and close with Enter. [automapal-orcie-fe]

const L = (key: string, name: string, turns: number, extra: Record<string, unknown> = {}) => ({ key, name, turns, inputTokens: turns * 1200, outputTokens: turns * 300, estTurns: 0, ...extra });
const MOCK = {
  range: "today", since: "2026-12-01", pricesDate: "2026-12-14",
  people: [L("p_owner", "Owner", 12, { included: true }), L("p_mia", "Mia (member)", 7, { costUsd: 0.42 })],
  agents: [L("ada", "ada", 12, { included: true }), L("router", "router", 7, { costUsd: 0.42 })],
  pairs: [{ person: "p_owner", agent: "ada", turns: 12, inputTokens: 14400, outputTokens: 3600, estTurns: 0, included: true },
    { person: "p_mia", agent: "router", turns: 7, inputTokens: 8400, outputTokens: 2100, estTurns: 0, costUsd: 0.42 }],
};

const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

for (const loc of ["en", "zh-CN"] as const) for (const w of [390, 1280]) {
  test(`Usage by keyboard in ${loc} at ${w}`, async ({ page }) => {
    await page.setViewportSize({ width: w, height: 844 });
    await signInAsOwner(page.request);
    await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), loc);
    const asked: string[] = [];
    await page.route("**/api/usage?*", (r) => { asked.push(new URL(r.request().url()).searchParams.get("range") ?? ""); return r.fulfill({ json: { ...MOCK, range: asked.at(-1) } }); });
    await page.goto("/settings/usage");
    const sec = page.getByTestId("usage-section");
    await expect(sec.getByTestId("usage-people-row")).toHaveCount(2);
    await expect(sec.getByRole("table")).toHaveCount(2);
    await expect(sec.getByRole("radiogroup").getByRole("radio")).toHaveCount(3);

    // #911 (commander): wait on state, not timing. The first answer is shown (no loading line) and the chosen range holds focus
    // before Tab, and each focus check retries until focus settles. The message says how many usage requests were made, so a
    // reload that took the rows away shows up in a failure. [automapal-orcie-fe]
    const range = (r: string) => sec.getByTestId(`usage-range-${r}`);
    const firstName = sec.getByTestId("usage-people-open").first();
    const tabTo = async (key: string, want: Locator) => {
      await page.keyboard.press(key);
      await expect(want, `${key} (usage asked: ${asked.join(",")})`).toBeFocused();
    };
    await expect(sec.getByTestId("usage-loading")).toHaveCount(0);

    // One tab stop: Tab from the chosen range skips the other two and lands on the first name button.
    await range("today").focus();
    await expect(range("today")).toBeFocused();
    await tabTo("Tab", firstName);
    await tabTo("Shift+Tab", range("today"));

    for (const [key, want] of [["ArrowRight", "7d"], ["ArrowRight", "30d"], ["ArrowRight", "today"], ["End", "30d"], ["Home", "today"], ["ArrowLeft", "30d"]] as const) {
      await page.keyboard.press(key);
      await expect(range(want), `${key} → ${want}`).toHaveAttribute("aria-checked", "true");
      await expect(range(want), `${key} → ${want} focused`).toBeFocused();
    }
    await expect.poll(() => asked.at(-1)).toBe("30d");
    await expect(sec.getByTestId("usage-loading")).toHaveCount(0);
    await expect(sec.getByTestId("usage-people-row")).toHaveCount(2);
    await expect(range("30d")).toBeFocused();

    // The chosen range is still the one tab stop; Enter on a name opens the other split and says so, Enter again closes it.
    await tabTo("Tab", firstName);
    await page.keyboard.press("Enter");
    await expect(firstName).toHaveAttribute("aria-expanded", "true");
    await expect(sec.getByTestId("usage-people-detail")).toHaveCount(1);
    await page.keyboard.press("Enter");
    await expect(firstName).toHaveAttribute("aria-expanded", "false");
    await expect(firstName).toBeFocused();
    expect(await sideways(page)).toBe(0);
  });
}
