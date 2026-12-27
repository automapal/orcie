// Board #232 [automapal-orcie-fe-4]: the agent profile (with its Runbooks and History tabs) and the Edit agent dialog on /org,
// by keyboard, in en and zh-CN at 390 and 1280 px. In each state the page must not scroll sideways, and axe must find nothing
// when ORCIE_AXE points at axe.min.js. Focus must never fall to the page: a failed save goes to the field the server named
// (else back to Save), a cleared report goes to the "Its job" heading, a failed clear back to Clear, a failed org save back to
// Save. The report and the refusals are answered by page.route; nothing is saved.
import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

test.use({ bypassCSP: true });
const AXE = process.env.ORCIE_AXE && existsSync(process.env.ORCIE_AXE) ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";

async function check(page: Page, label: string): Promise<void> {
  const width = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect.soft(width, `${label}: the page scrolls sideways`).toBeLessThanOrEqual(0);
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const found = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
    const r = await w.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  });
  expect.soft(found, `${label}: axe`).toEqual([]);
}
async function focused(page: Page): Promise<string> {
  return page.evaluate(() => { const e = document.activeElement as HTMLElement | null; return e?.getAttribute("data-testid") ?? e?.tagName.toLowerCase() ?? "(none)"; });
}
/** Keyboard only: focus the control, then Enter. */
async function press(t: Locator): Promise<void> { await t.focus(); await t.press("Enter"); }
const slow = (ms = 150) => new Promise((ok) => setTimeout(ok, ms));

for (const locale of ["en", "zh-CN"] as const) for (const width of [390, 1280] as const) {
  test(`profile + Edit agent a11y (${locale}, ${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    if (locale === "zh-CN") await page.addInitScript(() => localStorage.setItem("orcie.locale", "zh-CN"));
    await signInAsOwner(page.request);
    const { agents } = (await (await page.request.get("/api/agents")).json()) as { agents: { id: string; dmId: string }[] };
    const echo = agents.find((a) => a.id === "echo")!;
    // echo has a report until it is cleared; the first clear fails.
    let cleared = false, clears = 0;
    const at = new Date(Date.now() - 5 * 60_000).toISOString();
    await page.route("**/api/agents", async (route) => {
      if (route.request().method() !== "GET" || cleared) return route.fallback();
      const res = await route.fetch();
      const body = (await res.json()) as { agents: { id: string }[] };
      await route.fulfill({ response: res, json: { ...body, agents: body.agents.map((a) => (a.id === "echo" ? { ...a, report: { text: "Drafting the launch post", at } } : a)) } });
    });
    await page.route("**/api/agents/echo/report", async (r) => {
      if (r.request().method() !== "DELETE") return r.fallback();
      await slow();
      if (++clears === 1) return r.fulfill({ status: 500, json: { code: "internal" } });
      cleared = true;
      await r.fulfill({ status: 204, body: "" });
    });
    // Saves are refused: first for the role (focus goes to it), then with no field (focus goes back to Save).
    let saves = 0;
    await page.route(/\/api\/agents\/[^/]+$/, async (r) => {
      if (r.request().method() !== "PATCH") return r.fallback();
      await slow();
      saves++;
      await r.fulfill(saves === 1 ? { status: 400, json: { code: "too_long", field: "role" } } : { status: 500, json: { code: "internal" } });
    });

    await page.goto(`/c/${echo.dmId}`);
    if (!(await page.getByTestId("edit-profile").isVisible())) await page.getByTestId("agent-menu").click();
    await press(page.getByTestId("edit-profile"));
    await expect(page.getByTestId("profile-form")).toBeVisible();
    await expect.poll(() => focused(page), "opening the profile focuses its title").toBe("h1");
    await expect(page.getByTestId("profile-report")).toBeVisible();
    await check(page, "profile");

    // Clear: the first fails and stays on Clear, the second takes the section away and lands on "Its job".
    await press(page.getByTestId("profile-report-clear"));
    await expect(page.getByTestId("profile-report-clear-error")).toBeVisible();
    await expect.poll(() => focused(page)).toBe("profile-report-clear");
    await check(page, "clear failed");
    await press(page.getByTestId("profile-report-clear"));
    await expect(page.getByTestId("profile-report")).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("profile-job");

    // Save refused for the role → the role field; refused with no field → Save.
    await page.getByTestId("profile-role").fill("Echoes, carefully");
    await press(page.getByTestId("profile-save"));
    await expect(page.getByTestId("form-error")).toBeVisible();
    await expect.poll(() => focused(page)).toBe("profile-role");
    await expect(page.getByTestId("profile-role")).toHaveAttribute("aria-invalid", "true");
    await check(page, "save refused");
    await press(page.getByTestId("profile-save"));
    await expect.poll(() => saves).toBe(2);
    await expect.poll(() => focused(page)).toBe("profile-save");

    await page.getByTestId("profile-web").check();
    await expect(page.getByTestId("web-warning")).toBeVisible();
    await check(page, "web warning");

    // Tabs: one tab stop, arrows move focus and the panel.
    await page.getByTestId("profile-tab-profile").focus();
    await page.keyboard.press("ArrowRight");
    expect(await focused(page)).toBe("profile-tab-runbooks");
    await expect(page.getByTestId("profile-panel-runbooks")).toBeVisible();
    await page.waitForLoadState("networkidle");
    await check(page, "runbooks");
    await page.keyboard.press("ArrowRight");
    expect(await focused(page)).toBe("profile-tab-history");
    await expect(page.getByTestId("profile-panel-history")).toBeVisible();
    await page.waitForLoadState("networkidle");
    await check(page, "history");
    await page.keyboard.press("ArrowRight");
    expect(await focused(page)).toBe("profile-tab-profile");
    await press(page.getByTestId("form-cancel"));
    await expect(page.getByTestId("profile-form")).toHaveCount(0);
    await expect.poll(() => focused(page), "closing the profile returns focus to the chat").not.toBe("body");

    // Edit agent on /org: opens on its first field, a failed save stays on Save, Escape closes and returns to Edit.
    await page.goto("/org");
    await expect(page.getByTestId("org-edit").first()).toBeVisible();
    await page.waitForLoadState("networkidle");
    await check(page, "org");
    await press(page.getByTestId("org-edit").first());
    await expect(page.getByTestId("org-dialog")).toBeVisible();
    await expect.poll(() => focused(page)).not.toBe("body");
    await check(page, "org dialog");
    await page.getByTestId("org-team").fill("Launch");
    await press(page.getByTestId("org-save"));
    await expect(page.getByTestId("org-error")).toBeVisible();
    await expect.poll(() => focused(page)).toBe("org-save");
    await check(page, "org save refused");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("org-dialog")).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("org-edit");
  });
}
