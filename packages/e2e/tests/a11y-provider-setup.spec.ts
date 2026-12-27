import { expect, test, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// [automapal-orcie-fe] Settings → AI providers a11y, en and zh-CN at 390 and 1280. Add and Retry keep focus while their
// request runs (they were disabled, so focus fell to <body>); then focus goes to the setup heading while it builds, Retry
// when it fails, and the providers note once it's ready. Esc from a button or link in the ChatGPT, Claude, Gemini and
// DeepSeek sign-in cards closes the card with focus back on its opener (before, only Esc in a field did). No sideways
// scroll at 390. axe-core 4.x (wcag2a/aa, 21a/aa, 22aa, best-practice) was run by hand on b986c9da (before this change), on
// the idle, building, failed and ready setup block and each of the four sign-in cards: no violations in any of the 4 runs.
const STEPS = ["pull", "build", "bootstrap", "verify"];
const focused = (page: Page) => page.evaluate(() => { const e = document.activeElement as HTMLElement | null; return !e || e === document.body ? "body" : e.dataset.testid ?? e.tagName.toLowerCase(); });
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

for (const locale of ["en", "zh-CN"] as const) for (const width of [390, 1280]) {
  test(`provider setup and sign-in cards: focus and Esc, ${locale} at ${width}`, async ({ page }) => {
    test.setTimeout(120_000);
    await signInAsOwner(page.request);
    await page.setViewportSize({ width, height: 844 });
    if (locale === "zh-CN") await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
    let setup: object = { state: "idle", steps: STEPS, step: 0, percent: 0 };
    let ready = false;
    let posts = 0;
    let release: () => void = () => undefined;
    await page.route("**/api/events", (r) => r.abort());
    await page.route(/\/api\/providers(\?|$)/, (r) => r.fulfill({ json: { providers: [
      { id: "claude", label: "Claude", signedIn: false }, { id: "gemini", label: "Gemini", signedIn: false, kind: "google" },
      { id: "deepseek", label: "DeepSeek", signedIn: false },
      ready ? { id: "openai", label: "OpenAI", signedIn: false, kind: "chatgpt" } : { id: "openai", label: "OpenAI", signedIn: false, setup: "missing" },
    ] } }));
    await page.route(/\/api\/providers\/openai\/setup$/, async (r) => {
      if (r.request().method() !== "POST") return r.fulfill({ json: setup });
      posts++;
      await new Promise<void>((done) => { release = done; });
      setup = { state: "building", steps: STEPS, step: posts === 1 ? 0 : 2, percent: posts === 1 ? 5 : 70 };
      return r.fulfill({ status: 202, json: setup });
    });
    await page.route(/\/api\/providers\/openai\/signin/, (r) => r.request().method() === "POST"
      ? r.fulfill({ json: { id: "f1", verificationUrl: "https://auth.openai.com/codex/device", userCode: "ABCD-12345", expiresAt: new Date(Date.now() + 600_000).toISOString() } })
      : r.request().method() === "DELETE" ? r.fulfill({ status: 204 }) : r.fulfill({ json: { status: "pending" } }));
    await page.route(/\/api\/providers\/gemini\/signin$/, (r) => r.request().method() === "POST"
      ? r.fulfill({ json: { url: "https://accounts.google.com/o/oauth2/auth?x=1" } }) : r.fulfill({ status: 204 }));

    await page.goto("/settings/providers");
    const add = page.getByTestId("provider-add-openai");
    await expect(add).toBeVisible({ timeout: 20_000 });
    expect(await sideways(page)).toBeLessThanOrEqual(0);

    // Add: focus stays on it while the request runs, a second Enter doesn't start again, then the heading.
    await add.focus();
    await page.keyboard.press("Enter");
    await expect(add).toHaveAttribute("aria-disabled", "true");
    expect(await focused(page)).toBe("provider-add-openai");
    await page.keyboard.press("Enter");
    release();
    await expect(page.getByTestId("provider-setup-bar-openai")).toBeVisible();
    await expect.poll(() => focused(page)).toBe("provider-setup-head-openai");
    expect(posts).toBe(1);
    expect(await sideways(page)).toBeLessThanOrEqual(0);

    // It fails: focus on Retry, which keeps it while it restarts.
    setup = { state: "failed", steps: STEPS, step: 1, percent: 45, errorCode: "build_failed" };
    const retry = page.getByTestId("provider-setup-retry-openai");
    await expect(retry).toBeVisible({ timeout: 10_000 });
    await expect.poll(() => focused(page)).toBe("provider-setup-retry-openai");
    expect(await sideways(page)).toBeLessThanOrEqual(0);
    await page.keyboard.press("Enter");
    await expect(retry).toHaveAttribute("aria-disabled", "true");
    expect(await focused(page)).toBe("provider-setup-retry-openai");
    release();
    await expect.poll(() => focused(page)).toBe("provider-setup-head-openai");

    // Ready: the provider list's note, then the ChatGPT sign-in.
    setup = { state: "ready", steps: STEPS, step: 3, percent: 100 }; ready = true;
    const signIn = page.getByTestId("provider-signin-openai");
    await expect(signIn).toBeVisible({ timeout: 10_000 });
    await expect.poll(() => focused(page)).toBe("providers-note");

    // ChatGPT: Esc on Go cancels the sign-in, focus back on Sign in.
    await signIn.focus(); await page.keyboard.press("Enter");
    await page.getByTestId("provider-signin-go-openai").focus();
    expect(await sideways(page)).toBeLessThanOrEqual(0);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("provider-signin-flow-openai")).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("provider-signin-openai");

    // Claude: Esc on Cancel closes the card, focus back on its opener.
    await page.getByTestId("claude-signin-open").focus(); await page.keyboard.press("Enter");
    await expect(page.getByTestId("claude-signin-card")).toBeVisible();
    expect(await sideways(page)).toBeLessThanOrEqual(0);
    await page.getByTestId("claude-token-cancel").focus(); await page.keyboard.press("Escape");
    await expect(page.getByTestId("claude-signin-card")).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("claude-signin-open");

    // Gemini: Esc on the sign-in link closes the card, focus back on its opener.
    await page.getByTestId("gemini-signin-start").focus(); await page.keyboard.press("Enter");
    await expect(page.getByTestId("gemini-signin-open")).toBeVisible();
    expect(await sideways(page)).toBeLessThanOrEqual(0);
    await page.getByTestId("gemini-signin-open").focus(); await page.keyboard.press("Escape");
    await expect(page.getByTestId("gemini-signin-card")).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("gemini-signin-start");

    // DeepSeek: Esc on Cancel closes the card, focus back on its opener.
    await page.getByTestId("deepseek-key-open").focus(); await page.keyboard.press("Enter");
    await expect(page.getByTestId("deepseek-key-card")).toBeVisible();
    await page.getByTestId("deepseek-key-cancel").focus(); await page.keyboard.press("Escape");
    await expect(page.getByTestId("deepseek-key-card")).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("deepseek-key-open");
  });
}
