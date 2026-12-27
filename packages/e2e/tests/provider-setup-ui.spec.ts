import { expect, test, type Page } from "@playwright/test";
import { CSRF, signInAsOwner } from "./helpers";

// #385 (owner #419 item 5): adding a provider in Settings → AI providers builds its image on this Orcie and shows a clear
// progress bar (steps, current step, percent, a long-step hint), then a failure with Retry (a translated errorCode line, or
// the generic "Setup did not finish." with the server's plain words under it), and sign-in once ready. The
// contract shape is ProviderSetupStatus {state: idle|building|ready|failed, steps, step, percent, error?, errorCode?} on
// POST/GET /api/providers/:id/setup and the owner-only `provider-setup` event {id, providerId, ...status}. The UI
// flow stubs those routes and the SSE stream in that exact shape; one test hits the server's real setup routes. en + zh-CN
// at 390px and 1280px. [automapal-orcie-fe-4]
const STEPS = ["pull", "build", "bootstrap", "verify"] as const;
type SetupState = "idle" | "building" | "ready" | "failed";
interface SetupProgress { state: SetupState; steps: readonly string[]; step: number; percent: number; error?: string; errorCode?: string }
const progress = (over: Partial<SetupProgress> & Pick<SetupProgress, "state" | "step" | "percent">): SetupProgress => ({
  steps: [...STEPS], ...over,
  ...(over.error !== undefined ? { error: over.error } : {}),
});
const IDLE = progress({ state: "idle", step: 0, percent: 0 });
const PULL = progress({ state: "building", step: 0, percent: 5 });
const BUILD = progress({ state: "building", step: 1, percent: 45 });
const BOOTSTRAP = progress({ state: "building", step: 2, percent: 70 });
const VERIFY = progress({ state: "building", step: 3, percent: 90 });
const READY = progress({ state: "ready", step: 3, percent: 100 });

/** Stubs /api/providers, POST/GET /api/providers/openai/setup and the `provider-setup` SSE stream (one event per connection). */
async function mockSetup(page: Page) {
  const seen = { starts: 0, status: 0, events: 0 };
  let ready = false;
  let state: SetupProgress = IDLE;
  let closed = false;
  let eventId = 0;
  const queue: SetupProgress[] = [];
  const waiters: Array<(v: SetupProgress | undefined) => void> = [];
  const deliver = (payload: SetupProgress) => {
    const w = waiters.shift();
    if (w) w(payload); else queue.push(payload);
  };
  const push = (next: SetupProgress) => {
    state = next;
    if (next.state === "ready") ready = true;
    deliver(next);
  };

  // SSE: hold each connection until an event is pushed, send one event with its numeric id in both the SSE envelope and the
  // JSON body (as the server's stream does), then let EventSource reconnect (retry: 40ms) for the next one.
  await page.route("**/api/events", async (route) => {
    const payload = await new Promise<SetupProgress | undefined>((resolve) => {
      if (closed) return resolve(undefined);
      const queued = queue.shift();
      if (queued) return resolve(queued);
      waiters.push(resolve);
    });
    try {
      if (closed || !payload) return await route.abort();
      const id = ++eventId;
      seen.events++;
      const event = { id, type: "provider-setup", providerId: "openai", ...payload };
      await route.fulfill({ status: 200, headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
        body: `retry: 40\n\nid: ${id}\ndata: ${JSON.stringify(event)}\n\n` });
    } catch { /* the page closed while a connection was pending */ }
  });

  await page.route("**/api/providers**", async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === "/api/providers" && req.method() === "GET") {
      return route.fulfill({ json: { providers: [
        { id: "claude", signedIn: true },
        ready ? { id: "openai", signedIn: false } : { id: "openai", signedIn: false, setup: "missing" },
      ] } });
    }
    if (path === "/api/providers/openai/setup" && req.method() === "POST") {
      seen.starts++;
      state = PULL;
      return route.fulfill({ status: 202, json: state });
    }
    if (path === "/api/providers/openai/setup" && req.method() === "GET") {
      seen.status++;
      return route.fulfill({ json: state });
    }
    return route.continue();
  });

  return {
    seen, push,
    close: async () => { closed = true; while (waiters.length) waiters.shift()!(undefined); },
  };
}

async function expectStepStates(page: Page, states: readonly string[], currentIndex: number) {
  const steps = page.getByTestId("provider-setup-step-openai");
  await expect(steps).toHaveCount(4);
  for (let i = 0; i < 4; i++) {
    const item = steps.nth(i);
    await expect(item).toHaveAttribute("data-step", STEPS[i]!);
    await expect(item).toHaveAttribute("data-state", states[i]!);
    if (i === currentIndex) await expect(item).toHaveAttribute("aria-current", "step");
    else await expect(item).not.toHaveAttribute("aria-current", "step");
  }
}

for (const [lang, words] of [
  ["en", {
    notSetUp: "Not set up", settingUp: "Setting up…", setupFailed: "Setup failed", add: "Add OpenAI", hint: "Add OpenAI to build its agent image on this Orcie. This can take a few minutes.",
    step0: "Step 1 of 4: Pulling the base image · 5% done", long: "Pulling and building the image can take a few minutes.",
    step1: "Step 2 of 4: Building the OpenAI image · 45% done",
    step2: "Step 3 of 4: Preparing OpenAI · 70% done", step3: "Step 4 of 4: Checking OpenAI · 90% done",
    readyNote: "OpenAI is ready. Sign in to use it.", signIn: "Sign in with ChatGPT",
  }],
  ["zh-CN", {
    notSetUp: "尚未设置", settingUp: "正在设置…", setupFailed: "设置失败", add: "添加 OpenAI", hint: "添加 OpenAI 后，Orcie 会在这台电脑上构建它的智能体镜像。这可能需要几分钟。",
    step0: "第 1/4 步：拉取基础镜像 · 已完成 5%", long: "拉取并构建镜像可能需要几分钟。",
    step1: "第 2/4 步：构建 OpenAI 镜像 · 已完成 45%",
    step2: "第 3/4 步：准备 OpenAI · 已完成 70%", step3: "第 4/4 步：检查 OpenAI · 已完成 90%",
    readyNote: "OpenAI 已就绪，请登录后使用。", signIn: "用 ChatGPT 登录",
  }],
] as const) {
  for (const [w, h] of [[1280, 800], [390, 844]] as const) {
    test(`provider setup: idle, pull/build/bootstrap/verify, ready at ${w} (${lang})`, async ({ page }, info) => {
      await signInAsOwner(page.request);
      await page.setViewportSize({ width: w, height: h });
      if (lang !== "en") await page.addInitScript((l) => { try { localStorage.setItem("orcie.locale", l); } catch { /* none */ } }, lang);
      const mock = await mockSetup(page);
      const noSideways = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
      try {
        await page.goto("/settings/providers");
        // Idle: the provider is not set up, the GET status answers idle, and Add is offered.
        await expect(page.getByTestId("provider-state-openai")).toHaveText(words.notSetUp);
        await expect(page.getByTestId("provider-setup-openai")).toContainText(words.hint);
        await expect(page.getByTestId("provider-add-openai")).toHaveText(words.add);
        await expect(page.getByTestId("provider-setup-bar-openai")).toHaveCount(0);
        await expect.poll(() => mock.seen.status).toBeGreaterThanOrEqual(1);
        expect(mock.seen.starts).toBe(0);
        expect(await noSideways()).toBe(true);

        // Add: POST 202 building at pull (step 1/4, 5%) with the long-step hint.
        await page.getByTestId("provider-add-openai").click();
        await expect(page.getByTestId("provider-setup-bar-openai")).toHaveAttribute("value", "5");
        await expect(page.getByTestId("provider-state-openai")).toHaveText(words.settingUp);
        await expect(page.getByTestId("provider-setup-current-openai")).toHaveText(words.step0);
        await expect(page.getByTestId("provider-setup-step-openai")).toHaveCount(4);
        await expectStepStates(page, ["active", "pending", "pending", "pending"], 0);
        await expect(page.getByTestId("provider-setup-hint-openai")).toHaveText(words.long);
        expect(await noSideways()).toBe(true);

        // SSE event: build (2/4, 45%); the hint stays on build.
        mock.push(BUILD);
        await expect(page.getByTestId("provider-setup-bar-openai")).toHaveAttribute("value", "45");
        await expect(page.getByTestId("provider-setup-current-openai")).toHaveText(words.step1);
        await expectStepStates(page, ["done", "active", "pending", "pending"], 1);
        await expect(page.getByTestId("provider-setup-hint-openai")).toHaveText(words.long);
        await page.getByTestId("provider-setup-openai").screenshot({ path: info.outputPath(`provider-setup-build-${lang}-${w}.png`) });
        // #94: the 简体中文 and 390 variants check text and layout up to build; the rest of the flow runs once, in English at 1280. [automapal-orcie-frontend]
        if (lang !== "en" || w !== 1280) { expect(await noSideways()).toBe(true); return; }

        // SSE event: bootstrap (3/4, 70%); the long-step hint is gone.
        mock.push(BOOTSTRAP);
        await expect(page.getByTestId("provider-setup-bar-openai")).toHaveAttribute("value", "70");
        await expect(page.getByTestId("provider-setup-current-openai")).toHaveText(words.step2);
        await expectStepStates(page, ["done", "done", "active", "pending"], 2);
        await expect(page.getByTestId("provider-setup-hint-openai")).toHaveCount(0);

        // SSE event: verify (4/4, 90%), then ready (100%): setup goes away and sign-in is offered.
        mock.push(VERIFY);
        await expect(page.getByTestId("provider-setup-bar-openai")).toHaveAttribute("value", "90");
        await expect(page.getByTestId("provider-setup-current-openai")).toHaveText(words.step3);
        await expectStepStates(page, ["done", "done", "done", "active"], 3);

        mock.push(READY);
        await expect(page.getByTestId("provider-signin-openai")).toHaveText(words.signIn);
        await expect(page.getByTestId("provider-setup-openai")).toHaveCount(0);
        await expect(page.getByTestId("providers-note")).toHaveText(words.readyNote);
        expect(mock.seen.starts).toBe(1);
        await expect.poll(() => mock.seen.events).toBe(4);
        expect(await noSideways()).toBe(true);
      } finally { await mock.close(); }
    });
  }
}

// Failures carry the server's plain words (contract ProviderSetupStatus.error), never a code; one failed state per reason.
const ERRORS: ReadonlyArray<{ error: string; step: number; percent: number }> = [
  { error: "This install can't build agent images from the page. Run setup on the computer that runs Orcie.", step: 0, percent: 0 },
  { error: "no space left on device", step: 1, percent: 40 },
  { error: "the image build failed: no network", step: 1, percent: 45 },
  { error: "The build did not finish. Try again; if it keeps failing, check the computer's internet connection and free disk space.", step: 2, percent: 70 },
];
for (const { error, step, percent } of ERRORS) {
  test(`provider setup failure in plain words: ${error.slice(0, 40)}`, async ({ page }) => {
    await signInAsOwner(page.request);
    const mock = await mockSetup(page);
    const noSideways = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    try {
      await page.goto("/settings/providers");
      await expect(page.getByTestId("provider-state-openai")).toHaveText("Not set up");
      await page.getByTestId("provider-add-openai").click();
      await expect(page.getByTestId("provider-setup-bar-openai")).toHaveAttribute("value", "5");

      mock.push(progress({ state: "failed", step, percent, error }));
      const failure = page.getByTestId("provider-setup-error-openai");
      await expect(page.getByTestId("provider-state-openai")).toHaveText("Setup failed");
      // Only the failure words are the alert (not Retry), and Retry is described by them.
      const why = failure.getByRole("alert");
      await expect(why).toContainText("Setup did not finish.");
      await expect(why).toContainText(error);
      await expect(page.getByTestId("provider-setup-retry-openai")).toHaveAccessibleDescription(new RegExp(error.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
      await expect(failure).toContainText("Setup did not finish.");
      await expect(failure).toContainText(error);
      await expect(page.getByTestId("provider-setup-retry-openai")).toHaveText("Retry");
      await expect(page.getByTestId("provider-setup-bar-openai")).toHaveAttribute("value", String(percent));
      const states = STEPS.map((_, i) => i < step ? "done" : i === step ? "error" : "pending");
      await expectStepStates(page, states, step);
      await expect(page.getByTestId("provider-setup-hint-openai")).toHaveCount(0);
      await expect.poll(() => mock.seen.events).toBe(1);
      expect(await noSideways()).toBe(true);
    } finally { await mock.close(); }
  });
}

test("provider setup failure in Chinese at 390 with Retry, then ready", async ({ page }, info) => {
  await signInAsOwner(page.request);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
  const mock = await mockSetup(page);
  const noSideways = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  try {
    await page.goto("/settings/providers");
    await expect(page.getByTestId("provider-setup-openai")).toBeVisible();
    // #190 QA-2 [automapal-orcie-fe]: by keyboard, focus follows the block (#269): the heading while it builds, Retry on a
    // failure, the "ready" note once the sign-in takes the block's place.
    await page.getByTestId("provider-add-openai").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("provider-setup-bar-openai")).toHaveAttribute("value", "5");
    await expect(page.getByTestId("provider-setup-head-openai")).toBeFocused();

    // A failure without a code or a server reason shows the translated generic line only.
    mock.push(progress({ state: "failed", step: 2, percent: 70 }));
    await expect(page.getByTestId("provider-state-openai")).toHaveText("设置失败");
    await expect(page.getByTestId("provider-setup-error-openai")).toContainText("设置未完成。");
    await expect(page.getByTestId("provider-setup-retry-openai")).toHaveText("重试");
    await expect(page.getByTestId("provider-setup-retry-openai")).toBeFocused();
    expect(await noSideways()).toBe(true);
    await page.getByTestId("provider-setup-openai").screenshot({ path: info.outputPath("provider-setup-failed-zh-CN-390.png") });

    // Retry: POST starts again, the error clears, then a ready event offers sign-in.
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("provider-setup-error-openai")).toHaveCount(0);
    await expect(page.getByTestId("provider-setup-bar-openai")).toHaveAttribute("value", "5");
    await expect(page.getByTestId("provider-setup-head-openai")).toBeFocused();
    await expect(page.getByTestId("provider-state-openai")).toHaveText("正在设置…");
    expect(mock.seen.starts).toBe(2);
    mock.push(READY);
    await expect(page.getByTestId("provider-signin-openai")).toHaveText("用 ChatGPT 登录");
    await expect(page.getByTestId("provider-setup-openai")).toHaveCount(0);
    await expect(page.getByTestId("providers-note")).toHaveText("OpenAI 已就绪，请登录后使用。");
    await expect(page.getByTestId("providers-note")).toBeFocused();
    expect(await noSideways()).toBe(true);
  } finally { await mock.close(); }
});

// #385 errorCode: known codes use en/zh keys; `unknown` or a missing code shows the translated generic line over the server words.
for (const [lang, words] of [
  ["en", { build: "The OpenAI image could not be built. Check that Docker is running.", verify: "The OpenAI setup check failed.", interrupted: "Setting up OpenAI was interrupted.", unfinished: "Setup did not finish.", retry: "Retry" }],
  ["zh-CN", { build: "无法构建 OpenAI 镜像。请检查 Docker 是否在运行。", verify: "OpenAI 设置检查失败。", interrupted: "设置 OpenAI 被中断。", unfinished: "设置未完成。", retry: "重试" }],
] as const) {
  test(`provider setup translates errorCode and falls back to server words (${lang})`, async ({ page }) => {
    await signInAsOwner(page.request);
    if (lang !== "en") await page.addInitScript((l) => { try { localStorage.setItem("orcie.locale", l); } catch { /* none */ } }, lang);
    const mock = await mockSetup(page);
    const error = page.getByTestId("provider-setup-error-openai");
    try {
      await page.goto("/settings/providers");
      await page.getByTestId("provider-add-openai").click();
      await expect(page.getByTestId("provider-setup-bar-openai")).toHaveAttribute("value", "5");
      for (const [code, expected] of [["build_failed", words.build], ["verify_failed", words.verify], ["interrupted", words.interrupted]] as const) {
        mock.push(progress({ state: "failed", step: 1, percent: 40, error: "server plain words", errorCode: code }));
        await expect(error).toContainText(expected);
        await expect(error).not.toContainText("server plain words");
        await expect(page.getByTestId("provider-setup-retry-openai")).toHaveText(words.retry);
        await page.getByTestId("provider-setup-retry-openai").click();
        await expect(error).toHaveCount(0);
        await expect(page.getByTestId("provider-setup-bar-openai")).toHaveAttribute("value", "5");
      }
      mock.push(progress({ state: "failed", step: 1, percent: 40, error: "Other server words", errorCode: "unknown" }));
      await expect(error).toContainText(words.unfinished);
      await expect(error).toContainText("Other server words");
      await page.getByTestId("provider-setup-retry-openai").click();
      await expect(error).toHaveCount(0);
      await expect(page.getByTestId("provider-setup-bar-openai")).toHaveAttribute("value", "5");
      mock.push(progress({ state: "failed", step: 1, percent: 40, error: "Unmapped server words", errorCode: "future_code" }));
      await expect(error).toContainText(words.unfinished);
      await expect(error).toContainText("Unmapped server words");
      await page.getByTestId("provider-setup-retry-openai").click();
      await expect(error).toHaveCount(0);
      await expect(page.getByTestId("provider-setup-bar-openai")).toHaveAttribute("value", "5");
      mock.push(progress({ state: "failed", step: 1, percent: 40, error: "Plain server words" }));
      await expect(error).toContainText(words.unfinished);
      await expect(error).toContainText("Plain server words");
    } finally { await mock.close(); }
  });
}

// The server's real #385 routes (no route stubs): a registered provider is ready, an unknown one is 404 provider_unknown.
test("provider setup: the server's real setup routes answer in the contract shape", async ({ page }) => {
  const session = await signInAsOwner(page.request);
  const status = await page.request.get("/api/providers/claude/setup");
  expect(status.status()).toBe(200);
  expect(await status.json()).toEqual({ state: "ready", steps: [...STEPS], step: 3, percent: 100 });
  const start = await page.request.post("/api/providers/claude/setup", { data: {}, headers: { [CSRF]: session.csrfToken } });
  expect(start.status()).toBe(200);
  expect(await start.json()).toEqual({ state: "ready", steps: [...STEPS], step: 3, percent: 100 });
  const unknown = await page.request.get("/api/providers/no-such-provider/setup");
  expect(unknown.status()).toBe(404);
  expect(await unknown.json()).toMatchObject({ code: "provider_unknown" });
});
