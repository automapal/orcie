import { expect, test, type Page } from "@playwright/test";
import { CSRF, ECHO_DM, signInAsOwner } from "./helpers";

// The web app shell is still a stub (apps/web/src/main.tsx renders only the route kind), so these UI tests
// have nothing to drive yet. They stay in the tree and run with ORCIE_E2E_UI=1; drop this line when the shell lands.

// End-to-end smoke: sign in with the test-only fake sign-in, chat with the echo agent, reload a deep
// link, and keep the browser console free of CSP violations. Runs at desktop and phone width.

async function watchPage(page: Page) {
  const problems: string[] = [];
  page.on("console", (m) => {
    if (/content security policy|refused to (load|execute|apply)|violat/i.test(m.text())) problems.push(`console: ${m.text()}`);
  });
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  await page.addInitScript(() => {
    (window as unknown as { __csp: string[] }).__csp = [];
    document.addEventListener("securitypolicyviolation", (e) => (window as unknown as { __csp: string[] }).__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  return {
    async assertClean() {
      const seen = await page.evaluate(() => (window as unknown as { __csp?: string[] }).__csp ?? []);
      expect([...problems, ...seen]).toEqual([]);
    },
  };
}

test("owner chats with the echo agent, reloads, and the console stays clean", async ({ page, context }) => {
  const watch = await watchPage(page);
  await signInAsOwner(context.request);

  await page.goto("/");
  await expect(page.getByTestId("conversation-list")).toBeVisible();
  await page.getByTestId("conversation-item").filter({ hasText: /echo/i }).first().click();
  await expect(page).toHaveURL(new RegExp(`/c/${ECHO_DM}`));

  const text = `hello ${Date.now()}`;
  await page.getByTestId("composer-input").fill(text);
  await page.getByTestId("composer-send").click();
  const list = page.getByTestId("message-list");
  await expect(list).toContainText(text);
  await expect(list).toContainText(`echo: ${text}`, { timeout: 10_000 });

  await page.reload();
  await expect(page.getByTestId("message-list")).toContainText(`echo: ${text}`);
  await page.goto(`/c/${ECHO_DM}/m/1`);
  await expect(page.getByTestId("message-list")).toBeVisible();

  await watch.assertClean();
});

test("markup in a message shows as text and never runs", async ({ page, context }) => {
  const watch = await watchPage(page);
  await signInAsOwner(context.request);
  await page.goto(`/c/${ECHO_DM}`);
  const payload = `<img src=x onerror="window.__xss=1"><script>window.__xss=2</script>[x](javascript:window.__xss=3)`;
  await page.getByTestId("composer-input").fill(payload);
  await page.getByTestId("composer-send").click();
  const list = page.getByTestId("message-list");
  await expect(list).toContainText('<img src=x onerror="window.__xss=1">');
  await expect(list.locator("img[src='x'], script")).toHaveCount(0);
  await expect(list.locator("a[href^='javascript:' i]")).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
  await watch.assertClean();
});

test("odd addresses show a fallback, not a crash or someone else's data", async ({ page, context }) => {
  const watch = await watchPage(page);
  await signInAsOwner(context.request);
  const requested: string[] = [];
  page.on("request", (r) => {
    // Only calls the page itself makes; the document request for the odd address is the test's own.
    if (["fetch", "xhr", "eventsource"].includes(r.resourceType())) requested.push(new URL(r.url()).pathname);
  });
  for (const path of ["/c/not-a-real-id", "/c/..%2Fapi%2Fsession", "/c//x", `/c/${"a".repeat(80)}`, "/c/x/m/0", "/c/x/m/99999999999999999999"]) {
    await page.goto(path);
    await expect(page.getByTestId("signed-out")).toHaveCount(0);
    await expect(page.getByTestId("message")).toHaveCount(0);
  }
  expect(requested.filter((p) => p.includes("..") || /\/c\/.*\/api\//.test(p) || p.startsWith("/api/session/"))).toEqual([]);
  await watch.assertClean();
});

test("a revoked session signs the page out and stops it sending", async ({ page, context }) => {
  await signInAsOwner(context.request);
  const session = await (await context.request.get("/api/session")).json();
  await page.goto(`/c/${ECHO_DM}`);
  await expect(page.getByTestId("message-list")).toBeVisible();

  const out = await context.request.post("/api/session/logout", { headers: { [CSRF]: session.csrfToken } });
  expect(out.ok()).toBe(true);

  await expect(page.getByTestId("signed-out")).toBeVisible({ timeout: 20_000 });
  // The signed-out screen replaces the app; if a composer is still on screen it must not be usable.
  const send = page.getByTestId("composer-send");
  if ((await send.count()) > 0) await expect(send).toBeDisabled();
  expect((await context.request.get("/api/session")).status()).toBe(401);
});
