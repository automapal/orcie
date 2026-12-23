import { expect, test, type Locator, type Page, type Route } from "@playwright/test";
import { CSRF, ECHO_DM, signInAsOwner } from "./helpers";
import { contrastOf } from "./contrast";

// [automapal-orcie-frontend] #229 sweep follow-up (lead #110), in English and 简体中文, at 1280 and 390, light and dark:
// 1. A message's actions (Reply in thread, Copy text, Copy link) are at least 44px targets. They were 25px tall.
// 2. The trust marks ("read outside content", "untrusted reply") explain themselves in visible text. A tap, a click or Enter
//    opens the explanation under the post, and it used to be only a hover tooltip, which touch and keyboard never reach.
// The e2e server has no outside content and no connected service, so the page's own GETs are dressed. Step 2 marks echo's
// reply tainted in GET /messages, and step 3 dresses echo as connected in GET /api/agents, as p229-consent-ui.spec.ts does.
// The server's own tests cover when a post is tainted and when a reply comes from a service.

const json = (route: Route, body: unknown) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
const letters = () => Array.from({ length: 6 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");

/** The mark opens and closes its note by click and by keyboard, the note reads well, and the mark is a 44px tall target. */
async function checkMark(page: Page, post: Locator, testId: string, note: RegExp, zh: boolean) {
  const mark = post.getByTestId(testId);
  await expect(mark).toHaveText(zh ? /[一-鿿]/ : /[a-z]/);
  expect(await mark.evaluate((e) => e.tagName)).toBe("BUTTON");
  await expect(post.getByTestId(`${testId}-note`)).toHaveCount(0);
  await mark.click();
  const shown = post.getByTestId(`${testId}-note`);
  await expect(shown).toBeVisible();
  await expect(shown).toHaveText(note);
  if (zh) expect((await shown.textContent())!.replace(/Orcie/g, "")).not.toMatch(/[A-Za-z]{4,}/); // the product name is the one Latin word
  await expect(mark).toHaveAttribute("aria-expanded", "true");
  for (const el of [mark, shown]) {
    const c = await contrastOf(el);
    expect(c, `${testId} contrast`).not.toBeNull();
    expect(c!.ratio, `${testId} contrast`).toBeGreaterThanOrEqual(4.5);
  }
  // The hit area: 12px above and below the 11px text still lands on the mark (with the post's actions closed, as on a phone).
  await mark.evaluate((e) => (e as HTMLElement).blur());
  await page.mouse.move(0, 0);
  const box = (await mark.boundingBox())!;
  const hits = await page.evaluate(({ x, ys, id }) => ys.map((y) => document.elementFromPoint(x, y)?.closest(`[data-testid="${id}"]`) !== null),
    { x: box.x + box.width / 2, ys: [box.y - 12, box.y + box.height + 12], id: testId });
  expect(hits, `${testId} hit area`).toEqual([true, true]);
  // Its own box stays the height of its text (the phone-wide 44px button rule would stretch the header), the ::after pad is the target.
  expect(box.height, `${testId} height`).toBeLessThan(24);
  // The keyboard closes and reopens it.
  await mark.focus();
  await page.keyboard.press("Enter");
  await expect(shown).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(post.getByTestId(`${testId}-note`)).toBeVisible();
}

for (const locale of ["en", "zh-CN"] as const) for (const width of [1280, 390] as const) for (const scheme of ["light", "dark"] as const) {
  const zh = locale === "zh-CN";
  const tag = `${locale}-${width}-${scheme}`;
  test(`message actions and trust marks at ${tag}`, async ({ page }, info) => {
    const s = await signInAsOwner(page.request);
    await page.setViewportSize({ width, height: width === 390 ? 844 : 800 });
    await page.emulateMedia({ colorScheme: scheme });
    if (zh) await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
    const text = `marks ${letters()}`;
    const r = await page.request.post(`/api/conversations/${ECHO_DM}/messages`, { data: { text, clientMessageId: `p229m-${letters()}` }, headers: { [CSRF]: s.csrfToken } });
    expect(r.ok()).toBe(true);
    await expect.poll(async () => {
      const g = await page.request.get(`/api/conversations/${ECHO_DM}/messages`);
      return ((await g.json()) as { messages: { text: string }[] }).messages.some((m) => m.text === `echo: ${text}`);
    }, { timeout: 20_000 }).toBe(true);

    // 2's dressing: echo's reply to this test's message read outside content.
    await page.route((u) => u.pathname === `/api/conversations/${ECHO_DM}/messages`, async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      const body = (await (await route.fetch()).json()) as { messages: { text: string }[] };
      return json(route, { ...body, messages: body.messages.map((m) => (m.text === `echo: ${text}` ? { ...m, tainted: true } : m)) });
    });
    await page.goto(`/c/${ECHO_DM}`);
    const reply = page.getByTestId("message").filter({ hasText: `echo: ${text}` });
    await expect(reply).toBeVisible({ timeout: 20_000 });

    // 1. Every action is at least 44 by 44. Focus opens the actions without a pointer, at any width.
    await reply.getByTestId("copy-text").focus();
    const tools = reply.locator(".post-tools button");
    await expect(tools.first()).toBeVisible();
    for (const b of await tools.all()) {
      const box = (await b.boundingBox())!;
      expect(box.height, `${await b.textContent()} height`).toBeGreaterThanOrEqual(44);
      expect(box.width, `${await b.textContent()} width`).toBeGreaterThanOrEqual(44);
      // The bar stays inside the window.
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
    }
    // The bar sits above the post, so it never covers the post's own header (where the marks are).
    const bar = (await reply.locator(".post-tools").boundingBox())!;
    const head = (await reply.locator(".post-head").boundingBox())!;
    expect(bar.y + bar.height, "actions bar over the header").toBeLessThanOrEqual(head.y + 1);
    if (zh) for (const b of await tools.all()) await expect(b).not.toHaveText(/[A-Za-z]{3,}/);
    await info.attach(`actions-${tag}`, { body: await page.screenshot(), contentType: "image/png" });
    await page.keyboard.press("Escape");

    // 2. "read outside content" explains itself.
    await checkMark(page, reply, "post-tainted", zh ? /外部内容/ : /Check it before you act on it\./, zh);
    await info.attach(`tainted-${tag}`, { body: await page.screenshot(), contentType: "image/png" });

    // 3. "untrusted reply" explains itself (echo dressed as connected).
    await page.route((u) => u.pathname === "/api/agents" && u.search === "", async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      const body = (await (await route.fetch()).json()) as { agents: { id: string }[] };
      return json(route, { ...body, agents: body.agents.map((a) => (a.id === "echo" ? { ...a, kind: "connected", connector: { service: "Example Agents", status: "connected" } } : a)) });
    });
    await page.reload();
    await expect(reply.getByTestId("connected-untrusted")).toBeVisible({ timeout: 20_000 });
    await checkMark(page, reply, "connected-untrusted", zh ? /外部服务/ : /This reply comes from an outside service\./, zh);
    await info.attach(`untrusted-${tag}`, { body: await page.screenshot(), contentType: "image/png" });

    // 4. The first post of a short conversation, at the top of the scroller: its actions open below it, not cut off above.
    await page.route((u) => u.pathname === `/api/conversations/${ECHO_DM}/messages`, async (route) => {
      if (route.request().method() !== "GET") return route.continue();
      const body = (await (await route.fetch()).json()) as { messages: { text: string }[] };
      return json(route, { ...body, messages: body.messages.filter((m) => m.text === text || m.text === `echo: ${text}`) });
    });
    await page.reload();
    const first = page.getByTestId("message").first();
    await expect(first).toContainText(text, { timeout: 20_000 });
    await expect(page.getByTestId("message")).toHaveCount(2);
    const list = page.getByTestId("message-list");
    expect(await list.evaluate((e) => e.scrollTop)).toBe(0);
    await first.getByTestId("copy-text").focus();
    const firstBar = first.locator(".post-tools");
    await expect(firstBar).toBeVisible();
    const fb = (await firstBar.boundingBox())!;
    const lb = (await list.boundingBox())!;
    const fh = (await first.locator(".post-head").boundingBox())!;
    expect(fb.y, "first post's actions cut off at the top").toBeGreaterThanOrEqual(lb.y);
    expect(fb.y + fb.height, "first post's actions cut off at the bottom").toBeLessThanOrEqual(lb.y + lb.height);
    expect(fb.y, "first post's actions over its header").toBeGreaterThanOrEqual(fh.y + fh.height - 1);
    // Every button is really reachable there (on top, not under the next post).
    for (const b of await first.locator(".post-tools button").all()) {
      const bb = (await b.boundingBox())!;
      expect(await b.evaluate((e, p) => e.contains(document.elementFromPoint(p.x, p.y)), { x: bb.x + bb.width / 2, y: bb.y + bb.height / 2 })).toBe(true);
    }
    await info.attach(`first-${tag}`, { body: await page.screenshot(), contentType: "image/png" });
    await page.keyboard.press("Escape");
    // The second post's bar still opens above it.
    await page.getByTestId("message").nth(1).getByTestId("copy-text").focus();
    const sb = (await page.getByTestId("message").nth(1).locator(".post-tools").boundingBox())!;
    const sh = (await page.getByTestId("message").nth(1).locator(".post-head").boundingBox())!;
    expect(sb.y + sb.height).toBeLessThanOrEqual(sh.y + 1);
  });
}
