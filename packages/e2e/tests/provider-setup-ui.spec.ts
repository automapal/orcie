import { expect, test, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #385 (owner #419 item 5): adding a provider in Settings → AI providers builds its image on this Orcie and shows a clear
// progress bar (steps, current step, percent, an estimate), then failure with Retry per stable error code, and sign-in once
// ready. The /api/providers/:id/setup routes and the owner-only `provider-setup` SSE events are stubbed with page.route in
// the agreed #385 shape; en + zh-CN at 390px and 1280px. [automapal-orcie-fe-4]
const STEPS = ["pull", "build", "bootstrap", "verify"] as const;
type SetupState = "idle" | "building" | "ready" | "failed";
interface SetupProgress { state: SetupState; steps: readonly string[]; step: number; percent: number; error?: string; etaSeconds?: number }
const progress = (over: Partial<SetupProgress> & Pick<SetupProgress, "state" | "step" | "percent">): SetupProgress => ({
  steps: [...STEPS], ...over,
  ...(over.error !== undefined ? { error: over.error } : {}),
  ...(over.etaSeconds !== undefined ? { etaSeconds: over.etaSeconds } : {}),
});
const IDLE = progress({ state: "idle", step: 0, percent: 0 });
const PULL = progress({ state: "building", step: 0, percent: 5 });
const BUILD = progress({ state: "building", step: 1, percent: 45, etaSeconds: 120 });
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
  const queue: Record<string, unknown>[] = [];
  const waiters: Array<(v: Record<string, unknown> | undefined) => void> = [];
  const deliver = (payload: Record<string, unknown>) => {
    const w = waiters.shift();
    if (w) w(payload); else queue.push(payload);
  };
  const push = (next: SetupProgress) => {
    state = next;
    if (next.state === "ready") ready = true;
    deliver({ id: "openai", type: "provider-setup", ...next });
  };

  // SSE: hold each connection until an event is pushed, send one event with a numeric envelope id, then let EventSource
  // reconnect (retry: 40ms) for the next one.
  await page.route("**/api/events", async (route) => {
    const payload = await new Promise<Record<string, unknown> | undefined>((resolve) => {
      if (closed) return resolve(undefined);
      const queued = queue.shift();
      if (queued) return resolve(queued);
      waiters.push(resolve);
    });
    try {
      if (closed || !payload) return await route.abort();
      const id = ++eventId;
      seen.events++;
      await route.fulfill({ status: 200, headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
        body: `retry: 40\n\nid: ${id}\ndata: ${JSON.stringify(payload)}\n\n` });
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
    notSetUp: "Not set up", add: "Add OpenAI", hint: "Add OpenAI to build its agent image on this Orcie. This can take a few minutes.",
    step0: "Step 1 of 4: Pulling the base image · 5% done", long: "Pulling and building the image can take a few minutes.",
    step1: "Step 2 of 4: Building the OpenAI image · 45% done", eta: "About 2 min left",
    step2: "Step 3 of 4: Preparing OpenAI · 70% done", step3: "Step 4 of 4: Checking OpenAI · 90% done",
    readyNote: "OpenAI is ready. Sign in to use it.", signIn: "Sign in with ChatGPT",
  }],
  ["zh-CN", {
    notSetUp: "尚未设置", add: "添加 OpenAI", hint: "添加 OpenAI 后，Orcie 会在这台电脑上构建它的智能体镜像。这可能需要几分钟。",
    step0: "第 1/4 步：拉取基础镜像 · 已完成 5%", long: "拉取并构建镜像可能需要几分钟。",
    step1: "第 2/4 步：构建 OpenAI 镜像 · 已完成 45%", eta: "大约还需 2 分钟",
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

        // Add: POST 202 building at pull (step 1/4, 5%) with the long-step estimate.
        await page.getByTestId("provider-add-openai").click();
        await expect(page.getByTestId("provider-setup-bar-openai")).toHaveAttribute("value", "5");
        await expect(page.getByTestId("provider-setup-current-openai")).toHaveText(words.step0);
        await expect(page.getByTestId("provider-setup-step-openai")).toHaveCount(4);
        await expectStepStates(page, ["active", "pending", "pending", "pending"], 0);
        await expect(page.getByTestId("provider-setup-eta-openai")).toHaveText(words.long);
        expect(await noSideways()).toBe(true);

        // SSE event: build (2/4, 45%) with an eta estimate.
        mock.push(BUILD);
        await expect(page.getByTestId("provider-setup-bar-openai")).toHaveAttribute("value", "45");
        await expect(page.getByTestId("provider-setup-current-openai")).toHaveText(words.step1);
        await expectStepStates(page, ["done", "active", "pending", "pending"], 1);
        await expect(page.getByTestId("provider-setup-eta-openai")).toHaveText(words.eta);
        await page.getByTestId("provider-setup-openai").screenshot({ path: info.outputPath(`provider-setup-build-${lang}-${w}.png`) });

        // SSE event: bootstrap (3/4, 70%).
        mock.push(BOOTSTRAP);
        await expect(page.getByTestId("provider-setup-bar-openai")).toHaveAttribute("value", "70");
        await expect(page.getByTestId("provider-setup-current-openai")).toHaveText(words.step2);
        await expectStepStates(page, ["done", "done", "active", "pending"], 2);
        await expect(page.getByTestId("provider-setup-eta-openai")).toHaveCount(0);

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

// One failed case per agreed #385 error code, driven by a `provider-setup` SSE event.
const ERRORS: ReadonlyArray<{ code: string; step: number; percent: number; words: string }> = [
  { code: "no_docker", step: 1, percent: 20, words: "Docker isn't answering. Start Docker and try again." },
  { code: "disk_full", step: 1, percent: 40, words: "There isn't enough disk space to build the OpenAI image. Free some space and try again." },
  { code: "network", step: 0, percent: 15, words: "Couldn't reach the network to build the OpenAI image. Check your connection and try again." },
  { code: "pull_failed", step: 0, percent: 30, words: "The base image could not be pulled. Check your connection and try again." },
  { code: "build_failed", step: 1, percent: 45, words: "The OpenAI image could not be built. Check Docker and try again." },
  { code: "bootstrap_failed", step: 2, percent: 70, words: "OpenAI could not be prepared. Try again." },
  { code: "verify_failed", step: 3, percent: 90, words: "The OpenAI setup check failed. Try again." },
  { code: "timeout", step: 2, percent: 60, words: "Setting up OpenAI took too long. Try again." },
  { code: "unknown", step: 1, percent: 50, words: "Setting up OpenAI failed. Try again." },
];
for (const { code, step, percent, words } of ERRORS) {
  test(`provider setup failure: ${code}`, async ({ page }) => {
    await signInAsOwner(page.request);
    const mock = await mockSetup(page);
    const noSideways = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    try {
      await page.goto("/settings/providers");
      await expect(page.getByTestId("provider-state-openai")).toHaveText("Not set up");
      await page.getByTestId("provider-add-openai").click();
      await expect(page.getByTestId("provider-setup-bar-openai")).toHaveAttribute("value", "5");

      mock.push(progress({ state: "failed", step, percent, error: code }));
      const failure = page.getByTestId("provider-setup-error-openai");
      await expect(failure).toHaveAttribute("role", "alert");
      await expect(failure).toContainText(words);
      await expect(page.getByTestId("provider-setup-retry-openai")).toHaveText("Retry");
      await expect(page.getByTestId("provider-setup-bar-openai")).toHaveAttribute("value", String(percent));
      const states = STEPS.map((_, i) => i < step ? "done" : i === step ? "error" : "pending");
      await expectStepStates(page, states, step);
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
    await page.getByTestId("provider-add-openai").click();
    await expect(page.getByTestId("provider-setup-bar-openai")).toHaveAttribute("value", "5");

    mock.push(progress({ state: "failed", step: 2, percent: 70, error: "bootstrap_failed" }));
    await expect(page.getByTestId("provider-setup-error-openai")).toContainText("无法准备 OpenAI，请重试。");
    await expect(page.getByTestId("provider-setup-retry-openai")).toHaveText("重试");
    expect(await noSideways()).toBe(true);
    await page.getByTestId("provider-setup-openai").screenshot({ path: info.outputPath("provider-setup-failed-zh-CN-390.png") });

    // Retry: POST starts again, the error clears, then a ready event offers sign-in.
    await page.getByTestId("provider-setup-retry-openai").click();
    await expect(page.getByTestId("provider-setup-error-openai")).toHaveCount(0);
    await expect(page.getByTestId("provider-setup-bar-openai")).toHaveAttribute("value", "5");
    expect(mock.seen.starts).toBe(2);
    mock.push(READY);
    await expect(page.getByTestId("provider-signin-openai")).toHaveText("用 ChatGPT 登录");
    await expect(page.getByTestId("provider-setup-openai")).toHaveCount(0);
    await expect(page.getByTestId("providers-note")).toHaveText("OpenAI 已就绪，请登录后使用。");
    expect(await noSideways()).toBe(true);
  } finally { await mock.close(); }
});
