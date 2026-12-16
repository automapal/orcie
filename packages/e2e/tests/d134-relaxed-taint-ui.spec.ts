import { expect, test, type Page } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

// D134 (owner) on the page, real routes, a server of its own (relaxed mode is per install). An agent's reply from a turn that
// read a web page is tainted, and so is its tool call. With relaxed mode off the owner sees the "read outside content" chip
// and the call's "From untrusted web content" line. With relaxed mode on, after a reload, both are gone, and the message is
// still stored tainted. At 1280 and 390.
// Author: automapal-frontend-dev
const srv = ownServer("fe-d134-relaxed-taint");
test.beforeAll(async () => { await srv.setup(); });
test.afterAll(async () => { await srv.teardown(); });
const noOverflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  test(`relaxed mode hides the outside-content warnings at ${w}`, async ({ page }) => {
    const { request, csrf, cookies } = await srv.owner();
    const relax = async (on: boolean) => expect((await request.put("/api/safety/relaxed", { data: { on }, headers: { [CSRF]: csrf } })).status()).toBe(200);
    await relax(false); // the other width's test may have left it on
    const made = await request.post("/api/agents", { data: { name: `Ria${w}`, providerId: "fake" }, headers: { [CSRF]: csrf } });
    expect(made.status()).toBe(201);
    const agent = (await made.json()) as { dmId: string };

    // A turn that reads a web page, then looks something up: the reply and the lookup after the page are tainted. (The fake
    // provider keeps no input and output for the web call itself; the platform's recall keeps them.)
    expect((await srv.control("POST", "/api/test/script", { replies: [{ text: `read the page ${w}`, tools: [{ name: "WebFetch", args: { url: "https://news.example.net/today" } }, { name: "recall", args: { query: `news ${w}` } }] }] })).status).toBe(200);
    expect((await request.post(`/api/conversations/${agent.dmId}/messages`, { data: { text: "read today's news", clientMessageId: `d134-${w}` }, headers: { [CSRF]: csrf } })).ok()).toBe(true);
    type M = { text: string; senderRole: string; tainted?: boolean };
    const reply = async () => ((await (await request.get(`/api/conversations/${agent.dmId}/messages`)).json()) as { messages: M[] }).messages.find((m) => m.senderRole === "agent" && m.text === `read the page ${w}`);
    await expect.poll(async () => (await reply())?.tainted, { timeout: 15_000 }).toBe(true);

    await page.context().addCookies(cookies);
    await page.setViewportSize({ width: w, height: h });
    const show = async () => {
      await page.goto(`${srv.base()}/c/${agent.dmId}`);
      const post = page.getByTestId("message").filter({ hasText: `read the page ${w}` });
      await expect(post).toBeVisible();
      await post.getByTestId("tool-calls").locator("summary").click();
      const call = post.getByTestId("tool-call").filter({ hasText: "recall" });
      await call.getByTestId("call-detail-toggle").click();
      const trust = call.getByTestId("call-detail-trust");
      await expect(trust).toBeVisible();
      await trust.scrollIntoViewIfNeeded();
      // Off the message and its focus, so its action menu doesn't cover the header row (where the chip is) in the shots.
      await page.mouse.move(w - 2, 2);
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
      return { post, trust };
    };

    // Relaxed off: the chip and the untrusted line.
    let { post, trust } = await show();
    await expect(post.getByTestId("post-tainted")).toHaveText("read outside content");
    await expect(trust).toContainText("From untrusted web content");
    await expect(trust).toHaveClass(/warn/);
    expect(await noOverflow(page)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: test.info().outputPath(`d134-off-${w}.png`) });

    // Relaxed on, reload: both gone; the plain not-checked line instead. The message is still stored tainted.
    await relax(true);
    ({ post, trust } = await show());
    await expect(trust).toContainText("Orcie hasn't checked it");
    await expect(trust).not.toContainText("untrusted");
    await expect(trust).not.toHaveClass(/warn/);
    await expect(post.getByTestId("post-tainted")).toHaveCount(0);
    expect((await reply())?.tainted).toBe(true);
    expect(await noOverflow(page)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: test.info().outputPath(`d134-on-${w}.png`) });

    // Relaxed off again: the warnings are back.
    await relax(false);
    ({ post } = await show());
    await expect(post.getByTestId("post-tainted")).toBeVisible();
  });
}
