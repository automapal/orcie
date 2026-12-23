import { expect, test, type Page } from "@playwright/test";
import { serviceToken, signInAsOwner } from "./helpers";

// #558 a11y [automapal-orcie-fe]: by keyboard at 390px, en and zh-CN: the Local model card's edit form, remove ask and Check again,
// and the Agents overview model switch. Each control that hides itself sends focus to its row's matching control, not to the page.
// axe-core 4.x (wcag2a/aa, wcag21a/aa, wcag22aa, best-practice) was run by hand on these views at 390 in both locales (the repo has no axe
// dependency): before the fix, one serious label-content-name-mismatch on Check again in en; after it, no violations. The endpoint routes are
// stubbed as in p558-local-providers-ui.spec.ts (no local model server in e2e).

const LAB = "acct_lab";
const lab = { id: LAB, providerId: "local", label: "Lab", signedIn: true, kind: "key", addedAt: "2026-12-20T00:00:00Z", baseUrl: "http://10.0.0.5:11434",
  hasKey: true, models: ["llama"], toolsOk: { llama: true }, lastCheck: "2026-12-21T10:00:00Z" };
const WORDS = {
  en: { edit: "Edit Lab", check: "Check again: Lab", cancel: "Cancel" },
  "zh-CN": { edit: "编辑 Lab", check: "重新检查 Lab", cancel: "取消" },
} as const;

async function stub(page: Page) {
  const ep = { ...lab };
  const slow = () => new Promise((r) => setTimeout(r, 300));
  await page.route("**/api/providers", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    await route.fulfill({ json: { providers: [{ id: "local", signedIn: false }] } });
  });
  await page.route("**/api/models", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    await route.fulfill({ json: { providers: [
      { id: "claude", name: "Claude", signedIn: true, models: ["sonnet", "opus"], defaultModel: "sonnet" },
    ], models: ["sonnet", "opus"] } });
  });
  await page.route("**/api/providers/local/accounts**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === "/api/providers/local/accounts" && req.method() === "GET") return route.fulfill({ json: { accounts: [ep] } });
    if (path === `/api/providers/local/accounts/${LAB}` && req.method() === "PATCH") {
      await slow(); ep.label = (req.postDataJSON() as { label?: string }).label ?? ep.label;
      return route.fulfill({ json: { account: ep } });
    }
    if (path === `/api/providers/local/accounts/${LAB}/check` && req.method() === "POST") { await slow(); return route.fulfill({ json: { account: ep } }); }
    return route.fallback();
  });
}
const focused = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.testid ?? document.activeElement?.tagName ?? "");

for (const loc of ["en", "zh-CN"] as const) {
  test(`#558 a11y: Local model card and overview model switch by keyboard (${loc} 390)`, async ({ page }) => {
    const W = WORDS[loc];
    await page.setViewportSize({ width: 390, height: 844 });
    await signInAsOwner(page.request);
    await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), loc);
    await stub(page);
    await page.goto("/settings/providers");
    await expect(page.getByTestId(`local-endpoint-${LAB}`)).toBeVisible();
    await expect(page.getByTestId(`local-check-${LAB}`)).toHaveAccessibleName(W.check);

    // Edit opens a named form with focus in the name field; Escape closes it and focus is back on Edit.
    await page.getByTestId(`local-edit-${LAB}`).focus();
    await page.keyboard.press("Enter");
    const form = page.getByRole("form", { name: W.edit });
    await expect(form).toBeVisible();
    await expect(page.getByTestId(`local-edit-label-${LAB}`)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(form).toHaveCount(0);
    await expect(page.getByTestId(`local-edit-${LAB}`)).toBeFocused();

    // Cancel by keyboard: focus back on Edit.
    await page.keyboard.press("Enter");
    await form.getByRole("button", { name: W.cancel }).focus();
    await page.keyboard.press("Enter");
    await expect(form).toHaveCount(0);
    await expect(page.getByTestId(`local-edit-${LAB}`)).toBeFocused();

    // Save with Enter in the name field: focus back on the row's Edit (renamed).
    await page.keyboard.press("Enter");
    await page.keyboard.press("End");
    await page.keyboard.type("2");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId(`local-edit-form-${LAB}`)).toHaveCount(0);
    await expect(page.getByTestId(`local-edit-${LAB}`)).toBeFocused();
    await expect(page.getByTestId(`local-endpoint-${LAB}`)).toContainText("Lab2");

    // The remove ask: focus on its Remove; Escape and Cancel put focus back on the row's Remove.
    await page.getByTestId(`local-remove-${LAB}`).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId(`local-remove-confirm-${LAB}`)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId(`local-remove-ask-${LAB}`)).toHaveCount(0);
    await expect(page.getByTestId(`local-remove-${LAB}`)).toBeFocused();
    await page.keyboard.press("Enter");
    await page.getByTestId(`local-remove-ask-${LAB}`).getByRole("button", { name: W.cancel }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId(`local-remove-${LAB}`)).toBeFocused();

    // Check again keeps focus while checking (aria-disabled) and after.
    const check = page.getByTestId(`local-check-${LAB}`);
    await check.focus();
    await page.keyboard.press("Enter");
    await expect(check).toHaveAttribute("aria-disabled", "true");
    await expect(check).toBeFocused();
    await expect(check).not.toHaveAttribute("aria-disabled");
    await expect(check).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    // Agents overview: Cancel and Save on the model switch put focus back on the select.
    const seeded = await page.request.post("/api/test/seed-agent", { data: { name: `Ov ${loc} ${Date.now().toString(36)}`, providerId: "claude", model: "sonnet" }, headers: { authorization: `Bearer ${serviceToken()}` } });
    expect(seeded.status()).toBe(201);
    const agent = await seeded.json() as { id: string };
    await page.goto("/agents");
    const pick = page.getByTestId(`overview-model-${agent.id}`);
    await expect(pick).toBeVisible();
    await pick.focus();
    await pick.selectOption("claude/opus");
    const ask = page.getByTestId(`overview-confirm-${agent.id}`);
    await ask.getByRole("button", { name: W.cancel }).focus();
    await page.keyboard.press("Enter");
    await expect(ask).toHaveCount(0);
    await expect(pick).toBeFocused();
    await pick.selectOption("claude/opus");
    await page.getByTestId(`overview-save-${agent.id}`).focus();
    await page.keyboard.press("Enter");
    await expect(ask).toHaveCount(0);
    await expect(pick).toHaveValue("claude/opus");
    await expect(pick).toBeFocused();
    expect(await focused(page)).toBe(`overview-model-${agent.id}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}
