import { expect, test } from "@playwright/test";
import { CSRF, ECHO_DM, signInAsOwner } from "./helpers";

// #463: a new agent reply is read out once by a polite live region of its own (sender and text). The history that loads
// with the chat is not, your own post is not, and the typing line is not live. Author: automapal-orcie-fe-3.
const letters = () => Array.from({ length: 6 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");
const replies = async (page: import("@playwright/test").Page) =>
  ((await (await page.request.get(`/api/conversations/${ECHO_DM}/messages`)).json()) as { messages: { senderId: string; text: string }[] }).messages.filter((m) => m.senderId === "echo").length;

test("a new reply is announced once; history, your own post and typing are not", async ({ page }) => {
  const s = await signInAsOwner(page.request);
  // Some history first, so the chat opens with replies in it.
  const before = await replies(page);
  await page.request.post(`/api/conversations/${ECHO_DM}/messages`, { data: { text: `history ${letters()}`, clientMessageId: `lr-${letters()}` }, headers: { [CSRF]: s.csrfToken } });
  await expect.poll(() => replies(page)).toBeGreaterThan(before);

  await page.goto(`/c/${ECHO_DM}`);
  const announcer = page.getByTestId("reply-announcer");
  await expect(page.getByTestId("message").first()).toBeVisible();
  await expect(announcer).toHaveAttribute("aria-live", "polite");
  await expect(page.getByTestId("message-list")).toHaveAttribute("aria-live", "off");
  await page.waitForTimeout(500);
  await expect(announcer.locator("p"), "the history is not read out").toHaveCount(0);

  const text = `live ${letters()}`;
  await page.getByTestId("composer-input").fill(text);
  await page.keyboard.press("Enter");
  await expect(announcer.locator("p")).toHaveText([`echo: echo: ${text}`], { timeout: 15_000 });
  // The typing line, when it shows, is in no live region.
  expect(await page.evaluate(() => { const t = document.querySelector("[data-testid=typing]"); return !t || !t.closest("[aria-live]:not([aria-live=off]), [role=status], [role=alert]"); })).toBe(true);
  await page.waitForTimeout(800);
  await expect(announcer.locator("p"), "read once, and not your own post").toHaveCount(1);
});
