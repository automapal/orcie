import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { CSRF, signInAsOwner } from "./helpers";

// Room chat a11y [automapal-orcie-fe] (board #232): keyboard focus after each action in a room's chat view, at phone and
// desktop width, in English and Chinese. Before the fix: sending with the Send button and replying in a thread left focus
// on <body> (the button turns disabled), opening a thread left it on the opener, closing put it on <body>, and Esc did not
// close the thread. The message list also had role=separator <li>s, which an <ol> may not hold (axe "list", serious).
// An axe-core 4.x run (wcag2a/aa, 21a/aa, 22aa, best-practice) over the list, the composer and the thread panel was clean
// after the fix in all four runs; axe is not a repo dependency, so this spec checks what axe found by hand.
const focused = (page: Page) => page.evaluate(() => {
  const el = document.activeElement as HTMLElement | null;
  return el && el !== document.body ? (el.getAttribute("data-testid") ?? el.tagName.toLowerCase()) : "body";
});

let room: string;
async function roomId(request: APIRequestContext): Promise<string> {
  const s = await signInAsOwner(request);
  const convs = ((await (await request.get("/api/conversations")).json()) as { conversations: { id: string; kind: string; title?: string }[] }).conversations;
  let id = convs.find((c) => c.kind === "room" && c.title === "a11y chat room")?.id;
  if (!id) {
    const r = await request.post("/api/rooms", { data: { title: "a11y chat room", agentIds: ["echo"] }, headers: { [CSRF]: s.csrfToken } });
    expect(r.ok(), await r.text()).toBe(true);
    id = ((await r.json()) as { id: string }).id;
  }
  return id!;
}
test.beforeAll(async ({ request }) => { room = await roomId(request); });

for (const locale of ["en", "zh-CN"] as const) for (const width of [390, 1280]) {
  test(`room chat keeps keyboard focus in place (${locale}, ${width}px)`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width, height: 844 });
    if (locale === "zh-CN") await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
    await page.goto(`/c/${room}`);
    const input = page.getByTestId("composer-input");
    await expect(input).toBeVisible();

    const text = `a11y ${locale} ${width} ${Date.now()}`;
    await input.fill(text);
    await page.getByTestId("composer-send").click();
    const sent = page.getByTestId("message").filter({ hasText: text }).first();
    await expect(sent).toBeVisible();
    await expect.poll(() => focused(page)).toBe("composer-input");

    // No direct child of the message list carries role=separator (the day and "new" dividers hold it inside).
    expect(await page.locator("ol > li[role=separator]").count()).toBe(0);

    await sent.hover();
    await sent.getByTestId("open-thread").click();
    await expect(page.getByTestId("thread-panel")).toBeVisible();
    await expect.poll(() => focused(page)).toBe("thread-heading");

    const reply = `reply ${Date.now()}`;
    await page.getByTestId("thread-composer-input").fill(reply);
    await page.getByTestId("thread-composer-send").click();
    await expect(page.getByTestId("thread-panel").getByText(reply).first()).toBeVisible();
    await expect.poll(() => focused(page)).toBe("thread-composer-input");

    await page.getByTestId("thread-close").click();
    await expect(page.getByTestId("thread-panel")).toHaveCount(0);
    await expect.poll(() => focused(page)).toMatch(/^(open-thread|reply-action)$/);

    await page.keyboard.press("Enter");
    await expect(page.getByTestId("thread-panel")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("thread-panel")).toHaveCount(0);
    await expect.poll(() => focused(page)).toMatch(/^(open-thread|reply-action)$/);

    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  });
}
