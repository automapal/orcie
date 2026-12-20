import { expect, test, type Page, type Route } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #385 (owner #419 item 5): adding a provider in Settings → AI providers builds its image on this Orcie and shows a clear
// progress bar (steps, current step, percent, an estimate), then a failure with Retry, and sign-in once ready. en + zh-CN,
// at 390px and 1280px. The setup routes are mocked here in the agreed #385 shape; own-server setup tests cover the backend.
// [automapal-orcie-fe-4]
const STEPS = ["pull", "build", "bootstrap", "verify"];

async function mockSetup(page: Page, seen: { starts: number; polls: number }) {
  let ready = false;
  let starts = 0;
  await page.route("**/api/providers**", async (route: Route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.pathname === "/api/providers" && req.method() === "GET") {
      return route.fulfill({ json: { providers: [
        { id: "claude", signedIn: true },
        ready ? { id: "openai", signedIn: false } : { id: "openai", signedIn: false, setup: "missing" },
      ] } });
    }
    if (url.pathname === "/api/providers/openai/setup" && req.method() === "POST") {
      starts++; seen.starts = starts;
      if (starts === 1) return route.fulfill({ status: 202, json: { state: "building", steps: STEPS, step: 0, percent: 5 } });
      return route.fulfill({ status: 202, json: { state: "building", steps: STEPS, step: 2, percent: 70 } });
    }
    if (url.pathname === "/api/providers/openai/setup" && req.method() === "GET") {
      if (starts === 0) return route.fulfill({ json: { state: "idle", steps: STEPS, step: 0, percent: 0 } });
      seen.polls++;
      if (starts === 1) return route.fulfill({ json: { state: "failed", steps: STEPS, step: 1, percent: 45, error: "build_failed" } });
      ready = true;
      return route.fulfill({ json: { state: "ready", steps: STEPS, step: 3, percent: 100 } });
    }
    return route.continue();
  });
}

for (const [lang, words] of [
  ["en", { notSetUp: "Not set up", add: "Add OpenAI", hint: "Add OpenAI to build its agent image on this Orcie. This can take a few minutes.", step0: "Step 1 of 4: Pulling the base image · 5% done", long: "Pulling and building the image can take a few minutes.", failed: "The OpenAI image could not be built. Check Docker and try again.", retry: "Retry", step2: "Step 3 of 4: Preparing OpenAI · 70% done", signIn: "Sign in with ChatGPT" }],
  ["zh-CN", { notSetUp: "尚未设置", add: "添加 OpenAI", hint: "添加 OpenAI 后，Orcie 会在这台电脑上构建它的智能体镜像。这可能需要几分钟。", step0: "第 1/4 步：拉取基础镜像 · 已完成 5%", long: "拉取并构建镜像可能需要几分钟。", failed: "无法构建 OpenAI 镜像。请检查 Docker 后重试。", retry: "重试", step2: "第 3/4 步：准备 OpenAI · 已完成 70%", signIn: "用 ChatGPT 登录" }],
] as const) {
  for (const [w, h] of [[1280, 800], [390, 844]] as const) {
    test(`provider setup progress and retry at ${w} (${lang})`, async ({ page }, info) => {
      await signInAsOwner(page.request);
      await page.setViewportSize({ width: w, height: h });
      if (lang !== "en") await page.addInitScript((l) => { try { localStorage.setItem("orcie.locale", l); } catch { /* none */ } }, lang);
      const seen = { starts: 0, polls: 0 };
      await mockSetup(page, seen);
      const noSideways = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

      await page.goto("/settings/providers");
      await expect(page.getByTestId("provider-state-openai")).toHaveText(words.notSetUp);
      await expect(page.getByTestId("provider-setup-openai")).toContainText(words.hint);
      expect(await noSideways()).toBe(true);

      await page.getByTestId("provider-add-openai").click();
      await expect(page.getByTestId("provider-setup-bar-openai")).toHaveAttribute("value", "5");
      await expect(page.getByTestId("provider-setup-current-openai")).toHaveText(words.step0);
      await expect(page.getByTestId("provider-setup-step-openai")).toHaveCount(4);
      await expect(page.getByTestId("provider-setup-step-openai").first()).toHaveAttribute("data-state", "active");
      await expect(page.getByTestId("provider-setup-eta-openai")).toHaveText(words.long);
      expect(await noSideways()).toBe(true);
      await page.getByTestId("provider-setup-openai").screenshot({ path: info.outputPath(`provider-setup-${lang}-${w}.png`) });

      // The 2s fallback poll reports the failure with a stable code, shown in words with Retry.
      await expect(page.getByTestId("provider-setup-error-openai")).toContainText(words.failed, { timeout: 8000 });
      await expect(page.getByTestId("provider-setup-retry-openai")).toHaveText(words.retry);
      expect(await noSideways()).toBe(true);
      await page.getByTestId("provider-setup-openai").screenshot({ path: info.outputPath(`provider-setup-failed-${lang}-${w}.png`) });

      await page.getByTestId("provider-setup-retry-openai").click();
      await expect(page.getByTestId("provider-setup-current-openai")).toHaveText(words.step2);
      await expect(page.getByTestId("provider-setup-bar-openai")).toHaveAttribute("value", "70");
      // Ready: the setup block goes away and the provider's sign-in is offered.
      await expect(page.getByTestId("provider-signin-openai")).toHaveText(words.signIn, { timeout: 8000 });
      await expect(page.getByTestId("provider-setup-openai")).toHaveCount(0);
      expect(seen.starts).toBe(2);
      expect(seen.polls).toBeGreaterThanOrEqual(2);
      expect(await noSideways()).toBe(true);
    });
  }
}
