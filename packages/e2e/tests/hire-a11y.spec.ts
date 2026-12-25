import { expect, test, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// [automapal-orcie-fe] The Hire dialog by keyboard at 390, in English and Chinese: focus lands somewhere useful after each
// action. Before, a refused host hire, Cancel, "Back to chat" and "Show plan" all left focus on the page body.
// axe-core 4.x (wcag2a/aa, wcag21a/aa, wcag22aa, best-practice) run by hand over the dialog at 390 and 1280, en and zh-CN,
// in each state here (open, bad name, model filter, on this Mac, refused, link a session) and over the invite form's
// GrantsPicker (/people → New invite, each role, a room and an agent ticked): no violations. axe isn't a repo dependency.
const many = Array.from({ length: 14 }, (_, i) => `claude-model-${i}`);

async function mock(page: Page) {
  await page.route(/\/api\/models(\?|$)/, (r) => r.fulfill({ json: { providers: [
    { id: "claude", name: "Claude", signedIn: true, models: many, defaultModel: many[0] },
    { id: "codex", name: "Codex", signedIn: true, models: ["gpt-a"], defaultModel: "gpt-a" },
  ] } }));
  await page.route(/\/api\/safety\/host-agents(\?|$)/, (r) => r.fulfill({ json: { on: true } }));
  await page.route(/\/api\/host\/tmux-sessions(\?|$)/, (r) => r.fulfill({ json: { sessions: [] } }));
  await page.route(/\/api\/agents$/, (r) => r.request().method() === "POST" ? r.fulfill({ status: 400, json: { error: "folder_outside_home" } }) : r.fallback());
}

async function openHire(page: Page) {
  await page.goto("/");
  const top = page.getByTestId("hire-top");
  await top.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("hire-name")).toBeFocused();
}

for (const locale of ["en", "zh-CN"] as const) {
  test(`Hire dialog keeps keyboard focus at 390 (${locale})`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width: 390, height: 844 });
    if (locale === "zh-CN") await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* private mode */ } });
    await mock(page);
    await openHire(page);

    // The model filter and the radios keep focus where the owner is.
    await page.getByTestId("hire-model-filter").fill("model-1");
    await expect(page.getByTestId("hire-model-filter")).toBeFocused();
    const hostRadio = page.getByTestId("hire-where-host").locator("input");
    await hostRadio.focus();
    await page.keyboard.press("Space");
    await expect(hostRadio).toBeFocused();

    // A refused host hire: focus stays on Hire, which is described by the reason (an alert). #218 [automapal-orcie-fe]
    await page.getByTestId("hire-name").fill("Bo");
    await page.getByTestId("hire-role").fill("Writer");
    await page.getByTestId("hire-host-folder").fill("/etc");
    await page.getByTestId("hire-submit").focus();
    await page.keyboard.press("Enter");
    const err = page.getByTestId("hire-host-error");
    await expect(err).toBeVisible();
    await expect(err).toHaveAttribute("role", "alert");
    await expect(page.getByTestId("hire-submit")).toBeFocused();
    await expect(page.getByTestId("hire-submit")).toHaveAttribute("aria-describedby", new RegExp(`(^| )${await err.getAttribute("id")}( |$)`));

    // Back to chat: focus goes to HR's message box; Show plan: back to the name field.
    await page.getByTestId("plan-back").focus();
    await page.keyboard.press("Enter");
    await expect(page.locator("#message-box")).toBeFocused();
    await page.getByTestId("plan-open").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("hire-name")).toBeFocused();

    // Cancel: focus goes to the chat's message box.
    await page.getByTestId("hire-cancel").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("hire-plan")).toHaveCount(0);
    await expect(page.locator("#message-box")).toBeFocused();

    // Sending the plan to HR: focus goes to HR's message box.
    await openHire(page);
    await page.getByTestId("hire-name").fill("Cy");
    await page.getByTestId("hire-role").fill("Writer");
    await page.getByTestId("hire-submit").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("hire-plan")).toHaveCount(0);
    await expect(page.locator("#message-box")).toBeFocused();
  });
}
