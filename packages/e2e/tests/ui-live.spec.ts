import { expect, test, type Page } from "@playwright/test";
import { CSRF, ECHO_DM, raw, serviceToken, signInAsOwner } from "./helpers";

// Web UI acceptance, docs/design/web-ui.md §9, in a real browser against the fake provider.
// A turn is held open with the test controls so "Working…", the live row and Stop are deterministic.

const control = (method: string, route: string, body?: unknown) => raw(method, route, { authorization: `Bearer ${serviceToken()}` }, body === undefined ? undefined : JSON.stringify(body));
const heldTurns = async () => (JSON.parse((await control("GET", "/api/test/turns")).body) as { turns: Array<{ prompt: string }> }).turns.map((t) => t.prompt);
const letters = () => Array.from({ length: 6 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");

async function watch(page: Page) {
  const problems: string[] = [];
  page.on("console", (m) => { if (m.type() === "error" || /content security policy|violat/i.test(m.text())) problems.push(`console ${m.type()}: ${m.text()}`); });
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener("securitypolicyviolation", (e) => (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  return async () => {
    const csp = await page.evaluate(() => (window as unknown as { __csp?: string[] }).__csp ?? []);
    // A stream cut by a test reset can log a network error; anything else is a defect.
    expect([...problems.filter((p) => !/net::ERR_|Failed to load resource/.test(p)), ...csp]).toEqual([]);
  };
}
const noSideScroll = async (page: Page, where: string) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `horizontal scroll on ${where}`).toBeLessThanOrEqual(0);
// [automapal-orcie-fe-3] #704: echo's replies to this prompt (the fake answers "echo: <prompt>"). Not a count of all replies: the
// route returns the newest 100 messages, so the owner's own post pushes the oldest out and a reply count can drop by one.
const echoRepliesTo = async (page: Page, prompt: string) =>
  ((await (await page.request.get(`/api/conversations/${ECHO_DM}/messages`)).json()) as { messages: Array<{ senderId: string; text: string }> }).messages
    .filter((m) => m.senderId === "echo" && m.text.includes(prompt));

test.describe.configure({ mode: "serial" });
test.beforeEach(async () => { expect((await control("POST", "/api/test/reset")).status).toBe(200); });
test.afterEach(async () => { await control("POST", "/api/test/release"); });

for (const vp of [{ name: "desktop", width: 1280, height: 800 }, { name: "phone", width: 390, height: 844 }]) {
  test(`${vp.name} ${vp.width}px: a held turn shows Working…, the live row and Stop within a second, and all clear when the reply lands`, async ({ page }) => {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    const clean = await watch(page);
    await signInAsOwner(page.request);
    await page.goto("/");
    await expect(page.getByTestId("conversation-list")).toBeVisible();
    await noSideScroll(page, "home");
    await page.goto(`/c/${ECHO_DM}`);
    await expect(page.getByTestId("message-list")).toBeVisible();
    await noSideScroll(page, "conversation");

    expect((await control("POST", "/api/test/block")).status).toBe(200);
    const text = `work please ${letters()}`;
    await page.getByTestId("composer-input").fill(text);
    await page.getByTestId("composer-send").click();
    // The target is "within a second" (the owner's journey checks it on a real install). Here 3 s: with two CI jobs on one
    // machine (load ~12) the status took just over 1 s once, which says nothing about the page. It still fails if the status
    // only arrives with the reply, which the test holds back until it is released.
    await expect(page.getByTestId("conversation-status")).toContainText(/Working/i, { timeout: 3000 });
    await expect(page.getByTestId("activity-row")).toBeVisible({ timeout: 3000 });
    await expect(page.getByTestId("stop")).toBeVisible({ timeout: 3000 });
    // Owner: the working bar is readable in light and dark (it used the sidebar's dark theme colour under dark text).
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      const look = await page.getByTestId("activity-row").evaluate((el) => {
        // rgb(0-255) or color(srgb 0-1), which is how Chromium reports a color-mix() result.
        const rgb = (c: string) => { const v = (c.replace(/^color\(srgb/, "").match(/[\d.]+/g) ?? []).slice(0, 3).map(Number); return c.startsWith("color(srgb") ? v.map((x) => x * 255) : v; };
        const lum = (c: string) => { const [r, g, b] = rgb(c).map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!; };
        const who = el.querySelector(".who") ?? el;
        const bg = lum(getComputedStyle(el).backgroundColor), fg = lum(getComputedStyle(who).color);
        return { bgLight: bg > 0.5, contrast: (Math.max(bg, fg) + 0.05) / (Math.min(bg, fg) + 0.05) };
      });
      expect(look.bgLight, `working bar background in ${scheme} mode`).toBe(scheme === "light");
      expect(look.contrast, `working bar text contrast in ${scheme} mode`).toBeGreaterThanOrEqual(7);
    }
    await page.emulateMedia({ colorScheme: null });
    // Owner: space between the working bar and the message box below it (it sat flush, which looked cramped).
    const gap = await page.getByTestId("activity-row").evaluate((el) => {
      // [automapal-orcie-fe-2] skip out-of-flow siblings: the typing status (#337) is an sr-only (absolute) live region
      // kept mounted after the bar's live wrapper, and it takes no space, so the box below is the next sibling that is in the flow.
      const inFlow = (n: Element | null) => { while (n && /^(absolute|fixed)$/.test(getComputedStyle(n).position)) n = n.nextElementSibling; return n; };
      const next = (inFlow(el.nextElementSibling) ?? inFlow(el.parentElement!.nextElementSibling))!;
      return next.getBoundingClientRect().top - el.getBoundingClientRect().bottom;
    });
    expect(gap, "gap below the working bar").toBeGreaterThanOrEqual(8);
    if (vp.width >= 1280) {
      await expect(page.getByTestId("sidebar-footer")).toContainText(/1 working/i, { timeout: 1000 });
      await expect(page.locator(`[data-testid="conversation-item"][data-id="${ECHO_DM}"] [data-testid="status-dot"]`)).toHaveAttribute("data-status", "working");
    }
    await noSideScroll(page, "conversation while working");

    await control("POST", "/api/test/release");
    await expect.poll(async () => (await echoRepliesTo(page, text)).length, { timeout: 10_000 }).toBe(1);
    await expect(page.getByTestId("conversation-status")).not.toContainText(/Working/i, { timeout: 2000 });
    await expect(page.getByTestId("activity-row")).toHaveCount(0);
    await expect(page.getByTestId("stop")).toHaveCount(0);
    if (vp.width >= 1280) await expect(page.getByTestId("sidebar-footer")).not.toContainText(/working/i);
    await clean();
  });
}

test("Stop in the header ends a held turn, and nothing from it is posted", async ({ page }) => {
  const clean = await watch(page);
  await signInAsOwner(page.request);
  await page.goto(`/c/${ECHO_DM}`);
  await expect(page.getByTestId("message-list")).toBeVisible();
  expect((await control("POST", "/api/test/block")).status).toBe(200);
  const text = `stop this ${letters()}`;
  await page.getByTestId("composer-input").fill(text);
  await page.getByTestId("composer-send").click();
  await page.getByTestId("stop").click({ timeout: 2000 });
  await expect(page.getByTestId("conversation-status")).not.toContainText(/Working/i, { timeout: 3000 });
  await expect(page.getByTestId("activity-row")).toHaveCount(0);
  await control("POST", "/api/test/release");
  await page.waitForTimeout(1500);
  expect(await echoRepliesTo(page, text), "no reply from the stopped turn").toEqual([]);
  await clean();
});

// #208 [automapal-orcie-fe]: the live row's own Stop, one per working agent, no confirm; "Stopping…" until the turn ends.
for (const vp of [{ name: "desktop", width: 1280, height: 800 }, { name: "phone", width: 390, height: 844 }]) {
  test(`${vp.name} ${vp.width}px: Stop on the agent's line in the live row ends a held turn`, async ({ page }) => {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    const clean = await watch(page);
    page.on("dialog", (d) => { throw new Error(`no confirm expected, got: ${d.message()}`); });
    await signInAsOwner(page.request);
    await page.goto(`/c/${ECHO_DM}`);
    await expect(page.getByTestId("message-list")).toBeVisible();
    expect((await control("POST", "/api/test/block")).status).toBe(200);
    const text = `stop this line ${letters()}`;
    await page.getByTestId("composer-input").fill(text);
    await page.getByTestId("composer-send").click();
    // [automapal-orcie-fe-3] This test is about Stop, not speed (the test above checks "within a second"). Under load the
    // server can take over 3 s to start the turn, so wait for the held turn to reach the provider, then for the row.
    await expect.poll(async () => (await heldTurns()).filter((p) => p.includes(text)).length, { message: "the held turn started" }).toBe(1);
    const row = page.getByTestId("activity-row");
    const stop = row.getByTestId("activity-stop");
    await expect(stop).toHaveCount(1);
    await expect(stop).toHaveText("Stop");
    await expect(stop).toBeEnabled();
    // The button sits inside the row, on screen, with no sideways scroll.
    const [r, b] = [await row.boundingBox(), await stop.boundingBox()];
    expect(b!.x + b!.width, "Stop inside the live row").toBeLessThanOrEqual(r!.x + r!.width);
    await noSideScroll(page, "live row with Stop");
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await row.screenshot({ path: test.info().outputPath(`activity-stop-${vp.width}-${scheme}.png`) });
    }
    await page.emulateMedia({ colorScheme: null });
    // The turn ends when the server has handled the stop, so wait for its answer rather than a fixed 3 s after the click.
    const stopped = page.waitForResponse((res) => res.request().method() === "POST" && /\/api\/agents\/[^/]+\/stop$/.test(new URL(res.url()).pathname));
    await stop.click();
    const res = await stopped;
    expect(res.status(), "stop request").toBe(200);
    expect(((await res.json()) as { stopped: boolean }).stopped, "the server stopped a running turn").toBe(true);
    await expect(page.getByTestId("conversation-status")).not.toContainText(/Working/i);
    await expect(row).toHaveCount(0);
    await control("POST", "/api/test/release");
    await page.waitForTimeout(1500);
    expect(await echoRepliesTo(page, text), "no reply from the stopped turn").toEqual([]);
    await clean();
  });
}

test("unread agrees everywhere: bold row, badge, page title, then the New divider when opened", async ({ page }) => {
  const clean = await watch(page);
  const session = await signInAsOwner(page.request);
  // Start from a read DM, then look elsewhere while a reply arrives.
  await page.goto(`/c/${ECHO_DM}`);
  await expect(page.getByTestId("message-list")).toBeVisible();
  await page.goto("/c/general");
  await expect(page.getByTestId("message-list")).toBeVisible();
  const row = page.locator(`[data-testid="conversation-item"][data-id="${ECHO_DM}"]`);
  await expect(row).not.toHaveAttribute("data-unread", "true");
  // Other files leave unread conversations behind, so compare against the total before, and against the badges.
  const titleCount = async () => Number(/^\((\d+)\)/.exec(await page.title())?.[1] ?? 0);
  const badgeSum = async () => (await page.locator('[data-testid="conversation-item"] .badge').allTextContents()).reduce((a, t) => a + Number(t), 0);
  const totalBefore = await titleCount();

  const marker = `unread-check-${letters()}`;
  const r = await page.request.post(`/api/conversations/${ECHO_DM}/messages`, { data: { text: marker, clientMessageId: `ui-${letters()}` }, headers: { [CSRF]: session.csrfToken } });
  expect(r.ok()).toBe(true);
  await expect(row).toHaveAttribute("data-unread", "true", { timeout: 10_000 });
  await expect(row.locator(".badge")).toHaveText("1");
  expect(await row.evaluate((el) => Number(getComputedStyle(el.querySelector(".title") ?? el).fontWeight))).toBeGreaterThanOrEqual(600);
  await expect.poll(titleCount, { message: "the title counts one more unread" }).toBe(totalBefore + 1);
  expect(await titleCount(), "the title total equals the sidebar badges").toBe(await badgeSum());

  await row.click();
  await expect(page.getByTestId("new-divider")).toBeVisible();
  // The divider sits right before the agent's unread reply, not before the owner's own message.
  const nextIsEcho = await page.getByTestId("new-divider").evaluate((d) => {
    let n = d.nextElementSibling; while (n && !n.matches('[data-testid="message"]') && !n.querySelector('[data-testid="message"]')) n = n.nextElementSibling;
    return n ? (n.textContent ?? "") : "";
  });
  expect(nextIsEcho).not.toBe("");
  await expect(row).not.toHaveAttribute("data-unread", "true", { timeout: 5000 });
  await expect.poll(titleCount, { message: "the title drops back" }).toBe(totalBefore);
  await clean();
});

// Commander's finding on F4: live state is not replayed, so after a reload the page must rebuild "working" from
// GET /api/agents. Fixed on the client in 721ccaf (status-based working); the room case waits for workingIn on the server.
test("a reload during a running turn still shows Working… and Stop", async ({ page }) => {
  await signInAsOwner(page.request);
  await page.goto(`/c/${ECHO_DM}`);
  await expect(page.getByTestId("message-list")).toBeVisible();
  expect((await control("POST", "/api/test/block")).status).toBe(200);
  // QA (flake under load): wait on the server's own state, not the clock. The turn has started once the fake provider holds it.
  const echoTurns = async () => (JSON.parse((await control("GET", "/api/test/turns")).body) as { turns: Array<{ agentId: string }> }).turns.filter((t) => t.agentId === "echo").length;
  const before = await echoTurns();
  await page.getByTestId("composer-input").fill(`reload me ${letters()}`);
  await page.getByTestId("composer-send").click();
  await expect.poll(echoTurns, { message: "the turn reached the provider", timeout: 15_000 }).toBeGreaterThan(before);
  await expect(page.getByTestId("conversation-status")).toContainText(/Working/i, { timeout: 10_000 });
  await page.reload();
  await expect(page.getByTestId("message-list")).toBeVisible();
  await expect(page.getByTestId("conversation-status")).toContainText(/Working/i, { timeout: 10_000 });
  await expect(page.getByTestId("stop")).toBeVisible();
  await expect(page.getByTestId("activity-row")).toBeVisible();
  await control("POST", "/api/test/release");
  await expect(page.getByTestId("conversation-status")).not.toContainText(/Working/i, { timeout: 5000 });
  await expect(page.getByTestId("stop")).toHaveCount(0);
  await expect(page.getByTestId("activity-row")).toHaveCount(0);
});

test("a reload during a room turn still shows who is working there, and Stop (workingIn)", async ({ page }) => {
  const session = await signInAsOwner(page.request);
  const room = (await (await page.request.post("/api/rooms", { data: { title: `reload room ${letters()}`, agentIds: ["echo"] }, headers: { [CSRF]: session.csrfToken } })).json()) as { id: string };
  await page.goto(`/c/${room.id}`);
  await expect(page.getByTestId("message-list")).toBeVisible();
  expect((await control("POST", "/api/test/block")).status).toBe(200);
  await page.getByTestId("composer-input").fill(`@echo work in the room ${letters()}`);
  await page.getByTestId("composer-send").click();
  await expect(page.getByTestId("conversation-status")).toContainText(/echo working/i, { timeout: 2000 });
  await page.reload();
  await expect(page.getByTestId("message-list")).toBeVisible();
  await expect(page.getByTestId("conversation-status")).toContainText(/echo working/i, { timeout: 3000 });
  await expect(page.getByTestId("stop")).toBeVisible();
  // The agent's own DM is not where it works, so it does not show Working… there.
  await page.goto(`/c/${ECHO_DM}`);
  await expect(page.getByTestId("message-list")).toBeVisible();
  await expect(page.getByTestId("conversation-status")).not.toContainText(/Working/i);
  await control("POST", "/api/test/release");
  await page.goto(`/c/${room.id}`);
  await expect(page.getByTestId("conversation-status")).not.toContainText(/working/i, { timeout: 5000 });
  await expect(page.getByTestId("stop")).toHaveCount(0);
});

// D150 transcript wording: the running call reads as its readable tool name ("Web search") with "Deep diving for Ns…"; the
// call list is open by default.
test("the live row shows the readable tool name while a call is held, shows no argument it should not, and clears when the turn ends", async ({ page }) => {
  await signInAsOwner(page.request);
  await page.goto(`/c/${ECHO_DM}`);
  await expect(page.getByTestId("message-list")).toBeVisible();
  const marker = `<b>q${letters()}</b>`;
  expect((await control("POST", "/api/test/script", { replies: [{ text: "done", tools: [
    { name: "web_search", args: { query: marker }, hold: true },
    { name: "recall", args: { query: marker } },
  ] }] })).status).toBe(200);
  await page.getByTestId("composer-input").fill(`search please ${letters()}`);
  await page.getByTestId("composer-send").click();
  const row = page.getByTestId("activity-row");
  await expect(row).toContainText("Web search", { timeout: 3000 });
  await expect(page.getByTestId("stop")).toBeVisible();
  // The tool label is bold text; the marker (`<b>q…</b>`) must never become markup.
  const markerText = marker.replace(/<\/?b>/g, "");
  expect((await row.locator("b").allTextContents()).some((x) => x.includes(markerText)), "summaries are text, never markup").toBe(false);
  // The held call's clock ticks, and the turn total sits beside the count; both fit on a phone.
  const elapsed = page.getByTestId("activity-elapsed");
  await expect(elapsed).toHaveText(/^Deep diving for \d+s…$/);
  const first = await elapsed.textContent();
  await expect(elapsed).not.toHaveText(first ?? "", { timeout: 3000 });
  await expect(page.getByTestId("activity-turn")).toHaveText(/^1 tool call · \d+s$/);
  await page.setViewportSize({ width: 390, height: 844 });
  await noSideScroll(page, "live row with timers");
  await page.screenshot({ path: test.info().outputPath("live-timers-390.png") });
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(row, "web_search arguments are not on the allow-list").not.toContainText(markerText);
  // The call list starts open (D150), so the held call's row is there without a click.
  await expect(page.getByTestId("activity-call")).toHaveCount(1);
  await control("POST", "/api/test/release");
  await expect(row).toHaveCount(0, { timeout: 5000 });
  await expect(page.getByTestId("conversation-status")).not.toContainText(/Working/i);
  await expect(page.getByTestId("stop")).toHaveCount(0);
});
