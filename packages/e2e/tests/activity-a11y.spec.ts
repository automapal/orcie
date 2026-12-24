// Board #232 [automapal-orcie-fe-4]: the live activity row, in en and zh-CN at 390 and 1280 px. While echo is thinking (no calls
// yet) the line is text and its Stop is the only control; once a call runs the line is a disclosure button for the call list,
// with Stop beside it, not inside it. Both are reached by Tab, the toggle opens and closes the list by keyboard, and Stop
// stops the turn. In each state the page must not scroll sideways, and axe must find nothing (nested-interactive and the
// pulsing "thinking" text's contrast included) when ORCIE_AXE points at axe.min.js.
import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { ECHO_DM, raw, serviceToken, signInAsOwner } from "./helpers";

test.use({ bypassCSP: true });
const AXE = process.env.ORCIE_AXE && existsSync(process.env.ORCIE_AXE) ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
const control = (method: string, route: string, body?: unknown) => raw(method, route, { authorization: `Bearer ${serviceToken()}` }, body === undefined ? undefined : JSON.stringify(body));
const letters = () => Array.from({ length: 6 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");

async function check(page: Page, label: string): Promise<void> {
  const width = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect.soft(width, `${label}: the page scrolls sideways`).toBeLessThanOrEqual(0);
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const found = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
    // The message list's own markup (its day dividers) is #1018's, checked by files-a11y.spec; this pass is the live row.
    const r = await w.axe.run({ exclude: [[".pane-items"]] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  });
  expect.soft(found, `${label}: axe`).toEqual([]);
}
async function focused(page: Page): Promise<string> {
  return page.evaluate(() => { const e = document.activeElement as HTMLElement | null; return e?.getAttribute("data-testid") ?? e?.tagName.toLowerCase() ?? "(none)"; });
}
/** Tab forward from the composer's text box until `testId` has focus (at most 40 stops). */
async function tabTo(page: Page, testId: string, back = false): Promise<void> {
  for (let i = 0; i < 40 && (await focused(page)) !== testId; i++) await page.keyboard.press(back ? "Shift+Tab" : "Tab");
  expect(await focused(page), `Tab reaches ${testId}`).toBe(testId);
}

test.describe.configure({ mode: "serial" });
test.beforeEach(async () => { expect((await control("POST", "/api/test/reset")).status).toBe(200); });
test.afterEach(async () => { await control("POST", "/api/test/release"); });

for (const locale of ["en", "zh-CN"] as const) for (const width of [390, 1280] as const) {
  test(`live activity row a11y (${locale}, ${width})`, async ({ page }) => {
    const zh = locale === "zh-CN";
    await page.setViewportSize({ width, height: 844 });
    if (zh) await page.addInitScript(() => localStorage.setItem("orcie.locale", "zh-CN"));
    await signInAsOwner(page.request);
    await page.goto(`/c/${ECHO_DM}`);
    await expect(page.getByTestId("composer-input")).toBeVisible();
    const row = page.getByTestId("activity-row");
    const stop = row.getByTestId("activity-stop");

    // Thinking: the turn has started and made no call yet.
    expect((await control("POST", "/api/test/block")).status).toBe(200);
    await page.getByTestId("composer-input").fill(`think ${letters()}`);
    await page.getByTestId("composer-send").click();
    await expect(row.locator(".shimmer")).toHaveText(zh ? "正在思考…" : "is thinking…", { timeout: 10_000 });
    await expect(row.getByTestId("activity-toggle")).toHaveCount(0);
    await expect(row.getByRole("button")).toHaveCount(1);
    await expect(stop).toHaveAccessibleName(zh ? "停止 echo" : "Stop echo");
    await page.getByTestId("composer-input").focus();
    await tabTo(page, "activity-stop", true);
    await check(page, "thinking");
    await control("POST", "/api/test/release");
    await expect(row).toHaveCount(0, { timeout: 10_000 });

    // A held call: the line opens and closes the list by keyboard, and Stop beside it stops the turn.
    expect((await control("POST", "/api/test/script", { replies: [{ text: "done", tools: [{ name: "web_search", args: { query: "x" }, hold: true }] }] })).status).toBe(200);
    await page.getByTestId("composer-input").fill(`search ${letters()}`);
    await page.getByTestId("composer-send").click();
    const toggle = row.getByTestId("activity-toggle");
    await expect(toggle).toHaveAttribute("aria-expanded", "true", { timeout: 10_000 });
    await expect(row.getByTestId("activity-call")).toBeVisible();
    await expect(toggle.locator("button")).toHaveCount(0);
    await check(page, "running, list open");
    await page.getByTestId("composer-input").focus();
    await tabTo(page, "activity-toggle", true);
    await page.keyboard.press("Enter");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(row.getByTestId("activity-call")).toBeHidden();
    await check(page, "running, list closed");
    await page.keyboard.press("Space");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Tab");
    expect(await focused(page), "Stop follows the line").toBe("activity-stop");
    const stopped = page.waitForResponse((res) => res.request().method() === "POST" && /\/api\/agents\/[^/]+\/stop$/.test(new URL(res.url()).pathname));
    await page.keyboard.press("Enter");
    expect((await stopped).status(), "stop request").toBe(200);
    await expect(row).toHaveCount(0, { timeout: 10_000 });
    await page.screenshot({ path: test.info().outputPath(`activity-a11y-${locale}-${width}.png`) });
  });
}
