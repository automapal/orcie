import { expect, test, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #257 [automapal-orcie-fe]: the three worst problems from a zh-CN review of every Settings section at 390 and 1280,
// light and dark.
// 1. Browser → the download cap field had no app style: the browser's thin black box in light, a grey filled box in
//    dark, the digits against its edge, shorter than the 保存 button beside it.
// 2. Settings named two-step 两步登录 / 两步验证码 in some notes but 双重验证 on the button and in the sidebar.
// 3. Export's 设置双重验证 action was an inline link mid-sentence; Skills and Connectors use a plain button below the note.
// (2 and 3 are also unit-tested in apps/web/test/settings/p257-zh-settings-review.test.tsx.)

async function setUp(page: Page, w: number, scheme: "light" | "dark") {
  await signInAsOwner(page.request);
  await page.setViewportSize({ width: w, height: 844 });
  await page.emulateMedia({ colorScheme: scheme });
  await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
}

for (const scheme of ["light", "dark"] as const) for (const w of [390, 1280]) {
  test(`#257 browser cap field has the app's field style (${scheme} ${w})`, async ({ page }) => {
    await setUp(page, w, scheme);
    await page.goto("/settings/browser");
    const input = page.getByTestId("browser-cap");
    await expect(input).toBeVisible();
    const s = await input.evaluate((el) => {
      const probe = document.createElement("span");
      probe.style.color = "var(--bg)";
      document.body.append(probe);
      const bg = getComputedStyle(probe).color;
      probe.remove();
      const cs = getComputedStyle(el);
      return { pad: parseFloat(cs.paddingLeft), radius: parseFloat(cs.borderTopLeftRadius), bg: cs.backgroundColor, want: bg, h: el.getBoundingClientRect().height };
    });
    expect.soft(s.pad, "text off the field's edge").toBeGreaterThanOrEqual(8);
    expect.soft(s.radius, "rounded like other fields").toBeGreaterThan(0);
    expect.soft(s.bg, "app background, not the browser's").toBe(s.want);
    expect.soft(s.h, "as tall as the 保存 button").toBeGreaterThanOrEqual(44);
  });
}

test("#257 Settings notes say 双重验证, and Export's set-up action is a button", async ({ page }) => {
  await setUp(page, 390, "light");
  await page.route(/\/api\/agents(\?|$)/, (r) => r.request().method() === "GET" ? r.fulfill({ status: 403, json: { error: "set up two-step sign-in first", code: "2fa_setup_required" } }) : r.continue());
  for (const s of ["skills", "connectors", "export"]) {
    await page.goto(`/settings/${s}`);
    await expect(page.locator("main")).toContainText("双重验证");
    await expect.soft(page.locator("main"), s).not.toContainText("两步登录");
  }
  const btn = page.getByTestId("export-setup-2fa");
  await expect(btn).toBeVisible();
  await expect(btn).not.toHaveClass(/\blink\b/);
});
