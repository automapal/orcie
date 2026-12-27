import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { ownServer } from "./own-server";

// D59 step 1 on the page, end to end: the owner-only banner while Claude is signed out (on the page at 1280, at the top of the
// sidebar at 390, where Home is the sidebar alone), the Home step, the masked token card on Settings, and sign-out. QA's field
// rules: the token is never readable on screen, never in the page's HTML (the field is uncontrolled, so React can't mirror it
// into a `value` attribute), browser storage, the address or the console. A server of its own: PUT /api/providers/claude
// needs an owner who passed 2FA.
const srv = ownServer("qa-claude-ui");
const CANARY = "uiCanary";
const TOKEN = `sk-ant-oat01-${"Q".repeat(12)}${CANARY}${"z".repeat(12)}`;
const credFile = () => path.join(srv.dataDir(), "credentials", "qa-claude-ui", "provider", "claude");

async function leaks(page: Page, consoleLines: readonly string[]) {
  return page.evaluate((c) => ({
    text: document.body.innerText.includes(c),
    html: document.documentElement.outerHTML.includes(c),
    storage: JSON.stringify({ ...localStorage }).includes(c) || JSON.stringify({ ...sessionStorage }).includes(c),
    url: location.href.includes(c),
  }), CANARY).then((r) => ({ ...r, console: consoleLines.some((l) => l.includes(CANARY)) }));
}
const none = { text: false, html: false, storage: false, url: false, console: false };

test.describe("Claude sign-in on the page (D59)", () => {
  test.describe.configure({ mode: "serial" });
  test.beforeAll(async () => { await srv.setup(); });
  test.afterAll(async () => { await srv.teardown(); });

  test("banner and Home step while signed out; the masked card signs in, and the banner goes with no reload (1280)", async ({ page }) => {
    const { cookies } = await srv.owner();
    await page.context().addCookies(cookies);
    const lines: string[] = [];
    page.on("console", (m) => lines.push(m.text()));
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${srv.base()}/`);
    await expect(page.getByTestId("claude-banner")).toContainText("Sign in to an AI provider to start."); // D148 (#1432): a fresh install names no provider
    await expect(page.getByTestId("claude-banner")).toHaveAttribute("data-provider", "none");
    await expect(page.getByTestId("claude-banner-phone")).toBeHidden();
    await expect(page.locator('[data-testid="gs-step"][data-step="provider"]')).toHaveAttribute("data-done", "false");
    await page.screenshot({ path: test.info().outputPath("claude-banner-1280.png"), fullPage: true });

    await page.getByTestId("claude-banner-signin").click();
    await expect(page).toHaveURL(/\/settings\/providers$/);
    await expect(page.getByTestId("claude-token")).toHaveCount(0); // D148: the provider list, not Claude's token field
    await page.getByTestId("claude-signin-open").click(); // then the owner picks Claude
    const field = page.getByTestId("claude-token");
    await expect(field).toBeFocused();
    expect(await field.evaluate((e: HTMLInputElement) => ({ type: e.type, auto: e.getAttribute("autocomplete"), mask: getComputedStyle(e).getPropertyValue("-webkit-text-security"), form: e.form !== null })))
      .toEqual({ type: "text", auto: "off", mask: "disc", form: false });

    // A bad paste first: a fixed text, nothing sent, the field emptied.
    await page.keyboard.insertText("not a token");
    await page.getByTestId("claude-token-save").click();
    await expect(page.getByTestId("claude-signin-error")).toContainText("isn't a Claude sign-in token");
    await expect(field).toHaveValue("");

    await field.focus();
    await page.keyboard.insertText(`  ${TOKEN}  `); // the way a terminal copy often arrives
    expect(await leaks(page, lines)).toEqual(none);
    await expect(page.getByTestId("claude-step-install")).toContainText("No Claude Code yet?");
    await expect(page.getByTestId("claude-setup-token-cmd")).toHaveText("claude setup-token");
    await page.screenshot({ path: test.info().outputPath("claude-card-1280.png"), fullPage: true });
    await page.getByTestId("claude-token-save").click();
    await expect(page.getByTestId("provider-state-claude")).toHaveText("Signed in");
    await expect(page.getByTestId("claude-token")).toHaveCount(0);
    await expect(page.getByTestId("providers-note")).toContainText("Signed in to Claude");
    expect(fs.readFileSync(credFile(), "utf8").trim()).toBe(TOKEN);
    expect(await leaks(page, lines)).toEqual(none);

    await page.getByTestId("open-home").click(); // in-app navigation: no reload
    await expect(page.locator('[data-testid="gs-step"][data-step="provider"]')).toHaveAttribute("data-done", "true");
    await expect(page.getByTestId("claude-banner")).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath("claude-signed-in-1280.png"), fullPage: true });
  });

  test("sign-out from Settings brings the banner back; at 390 it sits at the top of the sidebar and the card fits", async ({ page }) => {
    const { cookies } = await srv.owner();
    await page.context().addCookies(cookies);
    const lines: string[] = [];
    page.on("console", (m) => lines.push(m.text()));
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${srv.base()}/settings/providers`);
    // One tap only asks (it stops every Claude agent); Cancel keeps the sign-in, and only the confirm signs out.
    await page.getByTestId("provider-signout-claude").click();
    await expect(page.getByTestId("provider-signout-ask-claude")).toContainText("Sign out of Claude?");
    await page.getByTestId("provider-signout-cancel-claude").click();
    await expect(page.getByTestId("provider-state-claude")).toHaveText("Signed in");
    expect(fs.existsSync(credFile())).toBe(true);
    await page.getByTestId("provider-signout-claude").click();
    await page.screenshot({ path: test.info().outputPath("claude-signout-ask-1280.png"), fullPage: true });
    await page.getByTestId("provider-signout-confirm-claude").click();
    await expect(page.getByTestId("provider-state-claude")).toHaveText("Not signed in");
    expect(fs.existsSync(credFile())).toBe(false);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${srv.base()}/`);
    const phone = page.getByTestId("claude-banner-phone");
    await expect(phone).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), "no sideways scroll at 390").toBe(true);
    await page.screenshot({ path: test.info().outputPath("claude-banner-390.png"), fullPage: true });
    await page.getByTestId("claude-banner-phone-signin").click();
    await expect(page).toHaveURL(/\/settings\/providers$/);
    await page.getByTestId("claude-signin-open").click(); // D148: the list first, then Claude's card
    const field = page.getByTestId("claude-token");
    await expect(field).toBeVisible();
    const box = (await field.boundingBox())!;
    expect(box.x >= 0 && box.x + box.width <= 390, "the field fits the phone").toBe(true);
    // #178: step 1 installs Claude Code, each command with a Copy button a thumb can hit, inside the phone's width.
    await expect(page.getByTestId("claude-install-cmd")).toHaveText("npm install -g @anthropic-ai/claude-code");
    const cardBox = (await page.getByTestId("claude-signin-card").boundingBox())!;
    for (const id of ["claude-install-copy", "claude-setup-token-copy"]) {
      const b = (await page.getByTestId(id).boundingBox())!;
      expect(b.height).toBeGreaterThanOrEqual(44);
      expect(b.x >= cardBox.x && b.x + b.width <= cardBox.x + cardBox.width, `${id} sits inside the card`).toBe(true);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await field.focus();
    await page.keyboard.insertText(TOKEN);
    expect(await leaks(page, lines)).toEqual(none);
    await page.screenshot({ path: test.info().outputPath("claude-card-390.png"), fullPage: true });
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("claude-token")).toHaveCount(0);
    expect(fs.existsSync(credFile())).toBe(false);
    await page.getByTestId("claude-signin-open").click();
    await expect(page.getByTestId("claude-token")).toHaveValue("");
    expect(await leaks(page, lines)).toEqual(none);
  });
});
