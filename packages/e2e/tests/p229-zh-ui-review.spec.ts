import { expect, test, type Locator, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #229 [automapal-orcie-fe]: the three worst problems from a zh-CN review of Hire, Providers and Settings at 390 and 1280 dark.
// 1. The Gemini code card's 登录 and 取消 buttons touched with no gap (its .row had no flex rule).
// 2. The ChatGPT and Google sign-in links kept the browser's default link colour instead of the app accent.
// 3. Notices (the Hire form's "还没有登录任何 AI 服务商" warning among them) were italic: CJK has no italic face, so the
//    browser slants the glyphs and they read badly.

const providers = { providers: [{ id: "claude", signedIn: false }, { id: "openai", signedIn: false }, { id: "gemini", signedIn: false }, { id: "deepseek", signedIn: false }] };
const flow = () => ({ id: "f".repeat(32), verificationUrl: "https://auth.openai.com/codex/device", userCode: "WXYZ-98765", expiresAt: new Date(Date.now() + 900_000).toISOString() });

async function setUp(page: Page, w: number, h: number) {
  await signInAsOwner(page.request);
  await page.setViewportSize({ width: w, height: h });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
  await page.route("**/api/providers", (r) => r.request().method() === "GET" ? r.fulfill({ json: providers }) : r.continue());
  await page.route("**/api/providers/openai/signin", (r) => r.fulfill({ json: flow() }));
  await page.route("**/api/providers/openai/signin/*", (r) => r.request().method() === "GET" ? r.fulfill({ json: { status: "pending" } }) : r.fulfill({ json: {} }));
  await page.route("**/api/providers/gemini/signin", (r) => r.fulfill({ json: { url: "https://accounts.google.com/o/oauth2/auth?x=1" } }));
}

/** The element's text colour, and the colour of var(--accent), both as computed rgb strings. */
const colours = (l: Locator) => l.evaluate((el) => {
  const probe = document.createElement("span");
  probe.style.color = "var(--accent)";
  document.body.append(probe);
  const accent = getComputedStyle(probe).color;
  probe.remove();
  return { link: getComputedStyle(el).color, accent };
});

for (const [w, h] of [[390, 844], [1280, 800]] as const) {
  test(`zh-CN Providers and Hire read well at ${w} dark (#229)`, async ({ page }, info) => {
    await setUp(page, w, h);
    await page.goto("/settings/providers");
    await page.getByTestId("provider-signin-openai").click();
    await page.getByTestId("gemini-signin-start").click();
    const save = page.getByTestId("gemini-code-save");
    const cancel = page.getByTestId("gemini-signin-cancel");
    await expect(cancel).toHaveText("取消");
    const a = (await save.boundingBox())!;
    const b = (await cancel.boundingBox())!;
    expect(Math.abs(a.y - b.y), "登录 and 取消 share a row").toBeLessThan(2);
    expect.soft(b.x - (a.x + a.width), "gap between 登录 and 取消").toBeGreaterThanOrEqual(8);
    for (const id of ["provider-signin-link-openai", "gemini-signin-open"]) {
      const link = page.getByTestId(id);
      await expect(link).toBeVisible();
      const c = await colours(link);
      expect.soft(c.link, `${id} uses the app accent`).toBe(c.accent);
    }
    await page.screenshot({ path: info.outputPath(`p229-providers-${w}.png`), fullPage: true });

    await page.goto("/");
    await page.getByTestId("hire-top").click();
    const warn = page.getByTestId("hire-no-provider");
    await expect(warn).toContainText("还没有登录任何 AI 服务商");
    await expect.soft(warn).toHaveCSS("font-style", "normal");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath(`p229-hire-${w}.png`), fullPage: true });
  });
}

test("notices stay italic in English (#229)", async ({ page }) => {
  await setUp(page, 1280, 800);
  await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "en"); } catch { /* none */ } });
  await page.goto("/");
  await page.getByTestId("hire-top").click();
  await expect(page.getByTestId("hire-no-provider")).toHaveCSS("font-style", "italic");
});
