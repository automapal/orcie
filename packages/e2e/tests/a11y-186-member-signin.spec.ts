// #186 [automapal-orcie-frontend]: the member sign-in (the Automapal page's password form and /join's) and the waiting page,
// by keyboard at 390 px in en and zh-CN. A refused sign-in puts focus on the field to fix (not the page, where it fell while
// Submit was disabled), the error is tied to the fields, nothing scrolls sideways, and axe (when ORCIE_AXE points at
// axe.min.js) finds nothing. The auth routes and the member session are mocked.
import { readFileSync } from "node:fs";
import { expect, test, type Page, type Route } from "@playwright/test";
import { ownServer } from "./own-server";
test.use({ bypassCSP: true });
const AXE = process.env.ORCIE_AXE ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
const TOKEN = "abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG";
const focusedId = (page: Page) => page.evaluate(() => { const e = document.activeElement as HTMLElement | null; return !e || e === document.body ? "BODY" : e.dataset.testid ?? e.tagName; });
async function check(page: Page, label: string, focus?: string) {
  if (focus) await expect.poll(() => focusedId(page), { message: `${label}: focus` }).toBe(focus);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${label}: overflow`).toBeLessThanOrEqual(0);
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[]; html: string }[] }[] }> } };
    const r = await w.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ") + " " + n.html.slice(0, 120)).join(" | ")}`);
  });
  expect(v, `${label}: axe`).toEqual([]);
}
const slow = (r: Route, status: number, json: object) => setTimeout(() => void r.fulfill({ status, json }), 300);
const describedBy = (page: Page, id: string) => page.getByTestId(id).getAttribute("aria-describedby");

const srv = ownServer("a11y-186-member-signin");
test.describe("#186 member sign-in + waiting page", () => {
test.describe.configure({ mode: "serial" });
test.beforeAll(async () => { await srv.setup(); });
test.afterAll(async () => { await srv.teardown(); });

for (const lang of ["en", "zh-CN"]) {
  test(`member password sign-in by keyboard at 390, ${lang}`, async ({ page }) => {
    await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), lang);
    await page.route("**/api/auth/methods", (r) => r.fulfill({ json: { google: true, lan: true, automapal: true } }));
    await page.route("**/api/auth/password", (r) => slow(r, 401, { error: "bad_credentials", code: "bad_credentials" }));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${srv.base()}/`);
    await expect(page.getByTestId("automapal-signin")).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", lang);
    await check(page, `${lang} page`);
    await page.getByTestId("password-signin").locator("summary").focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Tab");
    await check(page, `${lang} open`, "password-signin-email");
    // Empty: Enter in the email field says so and stays there.
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("password-signin-error")).toBeVisible();
    await check(page, `${lang} empty`, "password-signin-email");
    await expect(page.getByTestId("password-signin-email")).toHaveAttribute("aria-invalid", "true");
    await page.keyboard.type("a@b.co");
    await page.keyboard.press("Tab");
    await page.keyboard.type("wrong password");
    await page.keyboard.press("Tab");
    expect(await focusedId(page)).toBe("password-signin-submit");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("password-signin-submit")).toBeDisabled();
    await expect(page.getByTestId("password-signin-submit")).toBeEnabled();
    await check(page, `${lang} refused`, "password-signin-password");
    const err = await page.getByTestId("password-signin-error").getAttribute("id");
    expect(await describedBy(page, "password-signin-email")).toBe(err);
    expect(await describedBy(page, "password-signin-password")).toBe(err);
  });

  test(`/join password form by keyboard at 390, ${lang}`, async ({ page }) => {
    await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), lang);
    await page.route(`**/api/join/${TOKEN}`, (r) => r.fulfill({ json: { orcieName: "Harbor", kind: "link" } }));
    await page.route(`**/api/join/${TOKEN}/password`, (r) => slow(r, 409, { error: "email_taken", code: "email_taken" }));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${srv.base()}/join/${TOKEN}`);
    await expect(page.getByTestId("join-password-form")).toBeVisible();
    await check(page, `${lang} join`);
    await page.getByTestId("join-password-email").focus();
    await page.keyboard.type("a@b.co");
    await page.getByTestId("join-password-password").focus();
    await page.keyboard.type("short");
    await page.keyboard.press("Enter");
    await check(page, `${lang} too short`, "join-password-password");
    await page.keyboard.type(" but now long enough");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("join-password-error")).toHaveText(/./);
    await expect(page.getByTestId("join-password-submit")).toBeEnabled();
    await check(page, `${lang} taken`, "join-password-email");
    await expect(page.getByTestId("join-password-email")).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByTestId("join-password-password")).not.toHaveAttribute("aria-invalid");
  });

  for (const status of ["pending", "denied"]) test(`waiting page (${status}) at 390, ${lang}`, async ({ page }) => {
    await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), lang);
    await page.route("**/api/session", (r) => r.fulfill({ json: { role: "member", status, retryAfter: 7200, csrfToken: "x" } }));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${srv.base()}/`);
    await expect(page.getByTestId("waiting-approval")).toHaveAttribute("data-status", status);
    await expect(page.getByTestId("waiting-status")).toHaveAttribute("role", "status");
    await check(page, `${lang} ${status}`);
    // Tab from the top reaches the language picker, then Sign out, which is at least 24 px tall.
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    expect(await focusedId(page)).toBe("waiting-signout");
    const box = await page.getByTestId("waiting-signout").boundingBox();
    expect(Math.min(box!.width, box!.height)).toBeGreaterThanOrEqual(24);
  });
}
});
