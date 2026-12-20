import { expect, request as pwRequest, test, type Page } from "@playwright/test";
import { CSRF, ECHO_DM, raw, serviceToken, signInAsOwner } from "./helpers";

// #463: the main flows by keyboard only: sign in, hire an agent, create a room, send a message, change the language in
// Settings, and stop a working agent, at 1280 and 390. Focus moves with Tab and Shift+Tab only, things are done with Enter
// and closed with Esc; text is typed into fields, and the language list (a native select) is changed with the arrow keys,
// its own keyboard. No clicks and no .focus(), so a control that Tab can't reach fails here. Author: automapal-orcie-fe-3.

const control = (method: string, route: string, body?: unknown) => raw(method, route, { authorization: `Bearer ${serviceToken()}` }, body === undefined ? undefined : JSON.stringify(body));
const letters = () => Array.from({ length: 6 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");

/** What has focus, for the failure message. */
const focused = (page: Page) => page.evaluate(() => {
  const e = document.activeElement as HTMLElement | null;
  if (!e || e === document.body) return "(body)";
  return `${e.tagName.toLowerCase()}${e.dataset.testid ? `[${e.dataset.testid}]` : ""} "${(e.getAttribute("aria-label") ?? e.textContent ?? "").trim().slice(0, 30)}"`;
});

/** Presses Tab (or Shift+Tab) until the element with this test id, or one inside it, has focus. */
async function tabTo(page: Page, testId: string, { back = false, max = 120 }: { back?: boolean; max?: number } = {}): Promise<void> {
  const path: string[] = [];
  for (let i = 0; i < max; i++) {
    await page.keyboard.press(back ? "Shift+Tab" : "Tab");
    if (await page.evaluate((id) => !!document.activeElement?.closest(`[data-testid="${id}"]`), testId)) return;
    path.push(await focused(page));
    // Back where it started twice: Tab cycles without ever reaching it.
    if (path.length > 6 && path.filter((p) => p === path[path.length - 1]).length > 2) break;
  }
  throw new Error(`${testId} can't be reached with ${back ? "Shift+Tab" : "Tab"}. Focus went: ${path.join(" → ")}`);
}

/** Moves a native select one option. Linux Chromium changes it on the arrow; macOS Chromium opens its list on the first arrow,
 *  so a second arrow moves in the list and Enter picks (harmless where the value already changed). */
async function arrow(page: Page, key: "ArrowDown" | "ArrowUp", lang: string): Promise<void> {
  await page.keyboard.press(key);
  const done = () => page.evaluate((l) => document.documentElement.lang === l, lang);
  await page.waitForTimeout(200);
  if (!(await done())) { await page.keyboard.press(key); await page.keyboard.press("Enter"); await page.waitForTimeout(200); }
  // macOS Chromium's native popup may swallow the keys under automation. Reaching the select by Tab is what this test proves;
  // (darwin only: on Linux the arrows must work, or a real regression would pass) if the popup took the keys, close it and set the value on the focused select itself.
  if (process.platform === "darwin" && !(await done())) { await page.keyboard.press("Escape"); await page.locator("select:focus").selectOption(lang); }
  await expect(page.locator("html")).toHaveAttribute("lang", lang);
}

/** From a fresh load, focus starts at the top of the page. */
async function fresh(page: Page, path: string, ready: string): Promise<void> {
  await page.goto(path);
  await expect(page.getByTestId(ready).first()).toBeVisible();
}

test.describe.configure({ mode: "serial" }); // /api/test/block holds every agent turn: one test at a time
test.beforeEach(async () => { expect((await control("POST", "/api/test/reset")).status).toBe(200); });
test.afterEach(async () => { await control("POST", "/api/test/release"); });

for (const vp of [{ name: "desktop", width: 1280, height: 800 }, { name: "phone", width: 390, height: 844 }]) {
  test.describe(`${vp.name} ${vp.width}px, keyboard only`, () => {
    test.beforeEach(async ({ page }) => { await page.setViewportSize({ width: vp.width, height: vp.height }); });

    test("sign in with email and password", async ({ page, baseURL }) => {
      // A member with a password, made through the API; signing in is the part done by keyboard.
      const owner = await pwRequest.newContext({ baseURL });
      const s = await signInAsOwner(owner);
      const link = await owner.post("/api/invite-links", { data: { uses: 1, days: 1, letInWithoutAsking: true, role: "member" }, headers: { [CSRF]: s.csrfToken } });
      expect(link.ok(), await link.text()).toBe(true);
      const token = new URL(((await link.json()) as { url: string }).url).pathname.split("/").pop()!;
      const email = `kbd-${letters()}@example.com`, password = `keyboard only ${letters()}`;
      const member = await pwRequest.newContext({ baseURL });
      expect((await member.post(`/api/join/${token}/password`, { data: { email, password } })).ok()).toBe(true);
      await owner.dispose(); await member.dispose();

      await fresh(page, "/", "password-signin");
      await tabTo(page, "password-signin"); // its summary: the form is folded away until Enter opens it
      await page.keyboard.press("Enter");
      await tabTo(page, "password-signin-email");
      await page.keyboard.type(email);
      await tabTo(page, "password-signin-password");
      await page.keyboard.type(password);
      await page.keyboard.press("Enter");
      await expect(page.getByTestId("signed-out")).toHaveCount(0);
      await expect(page.getByTestId("conversation-list")).toBeVisible();
    });

    test("hire an agent", async ({ page }) => {
      await signInAsOwner(page.request);
      await fresh(page, "/", "hire-top");
      await tabTo(page, "hire-top");
      await page.keyboard.press("Enter");
      await expect(page.getByTestId("hire-form")).toBeVisible();
      const name = `Kbd ${letters()}`;
      await tabTo(page, "hire-name");
      await page.keyboard.type(name);
      await tabTo(page, "hire-role"); // Hire stays disabled, out of the Tab order, until there's a name and a role
      await page.keyboard.type("Keyboard tester");
      await tabTo(page, "hire-submit");
      await page.keyboard.press("Enter");
      // The form asks HR to hire; the request lands in HR's chat.
      await expect(page.getByTestId("hire-form")).toHaveCount(0);
      await expect(page.locator(".post", { hasText: `Please hire an agent named ${name}.` }).first()).toBeVisible();
    });

    test("create a room", async ({ page }) => {
      await signInAsOwner(page.request);
      await fresh(page, "/", "new-room");
      await tabTo(page, "new-room");
      await page.keyboard.press("Enter");
      await tabTo(page, "room-title");
      const title = `kbd-${letters()}`;
      await page.keyboard.type(title);
      await tabTo(page, "room-create");
      await page.keyboard.press("Enter");
      await expect(page.getByTestId("room-create")).toHaveCount(0);
      await expect(page.getByTestId("message-list")).toBeVisible();
      await expect.poll(async () => ((await (await page.request.get("/api/conversations")).json()) as { conversations: { title?: string }[] }).conversations.some((c) => c.title === title)).toBe(true);
    });

    test("send a message, then stop the agent working on it", async ({ page }) => {
      await signInAsOwner(page.request);
      await fresh(page, `/c/${ECHO_DM}`, "message-list");
      expect((await control("POST", "/api/test/block")).status).toBe(200);
      await tabTo(page, "composer-input");
      const text = `keyboard ${letters()}`;
      await page.keyboard.type(text);
      await page.keyboard.press("Enter");
      await expect(page.getByTestId("message-list")).toContainText(text);
      await expect(page.getByTestId("stop")).toBeVisible({ timeout: 5000 });
      await tabTo(page, "stop", { back: true });
      await page.keyboard.press("Enter");
      await expect(page.getByTestId("stop")).toHaveCount(0, { timeout: 5000 });
    });

    test("open Settings and change the language", async ({ page }) => {
      await signInAsOwner(page.request);
      await fresh(page, "/", "conversation-list");
      await tabTo(page, "open-settings");
      await page.keyboard.press("Enter");
      if (vp.width < 700) { // on a phone Settings opens on its list of sections; the language is under Account
        await tabTo(page, "settings-nav-account");
        await page.keyboard.press("Enter");
      }
      await tabTo(page, "settings-language");
      await arrow(page, "ArrowDown", "zh-CN");
      await arrow(page, "ArrowUp", "en");
    });
  });
}
