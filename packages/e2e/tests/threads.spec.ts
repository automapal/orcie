import { expect, test } from "@playwright/test";
import type { ConversationView } from "@orcie/contract";
import { CSRF, ECHO_DM, signInAsOwner } from "./helpers";

// Scenario 3 and the thread panel: a thread reply changes neither the conversation's last message nor its
// place in the main list, the thread view shows it, and reply text renders as text.

const conv = async (request: import("@playwright/test").APIRequestContext) =>
  ((await (await request.get("/api/conversations")).json()) as { conversations: ConversationView[] }).conversations.find((c) => c.id === ECHO_DM)!;

test("scenario 3 over the API: a thread reply leaves lastSeq and lastMessageAt unchanged", async ({ request }) => {
  const s = await signInAsOwner(request);
  const post = (data: object) => request.post(`/api/conversations/${ECHO_DM}/messages`, { data, headers: { [CSRF]: s.csrfToken } });
  const parent = await post({ text: `parent ${Date.now()}`, clientMessageId: `p-${Date.now()}` });
  expect(parent.ok()).toBe(true);
  const parentSeq = ((await parent.json()) as { message: { seq: number } }).message.seq;
  await expect.poll(async () => (await conv(request)).lastSeq, { timeout: 10_000 }).toBeGreaterThan(parentSeq); // the echo reply lands
  const before = await conv(request);
  const reply = await post({ text: `reply ${Date.now()}`, clientMessageId: `r-${Date.now()}`, parentSeq });
  expect(reply.ok()).toBe(true);
  await new Promise((r) => setTimeout(r, 1500)); // give any agent turn on the reply time to land
  const after = await conv(request);
  expect(after.lastSeq, "last message unchanged").toBe(before.lastSeq);
  expect(after.lastMessageAt ?? null).toBe(before.lastMessageAt ?? null);
  const thread = await request.get(`/api/conversations/${ECHO_DM}/threads/${parentSeq}`);
  expect(thread.ok()).toBe(true);
  expect(JSON.stringify(await thread.json())).toContain("reply ");
});

test("thread panel: reply shows in the panel only, markup stays text, and the parent count goes up", async ({ page, context }) => {
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(e.message));
  await signInAsOwner(context.request);
  await page.goto(`/c/${ECHO_DM}`);
  const parentText = `thread parent ${Date.now()}`;
  await page.getByTestId("composer-input").fill(parentText);
  await page.getByTestId("composer-send").click();
  const list = page.getByTestId("message-list");
  await expect(list).toContainText(parentText);

  const parentMsg = page.getByTestId("message").filter({ hasText: parentText }).first();
  await parentMsg.hover(); // the message's tools show on hover, as for a person
  await parentMsg.getByTestId("open-thread").click();
  const panel = page.getByTestId("thread-panel");
  await expect(panel).toBeVisible();
  await expect(page.getByTestId("thread-parent")).toContainText(parentText);

  const marker = `replymark${Date.now()}`;
  const replyText = `<img src=x onerror="window.__xss=1">${marker}`;
  await page.getByTestId("thread-composer-input").fill(replyText);
  await page.getByTestId("thread-composer-send").click();
  await expect(panel).toContainText('<img src=x onerror="window.__xss=1">');
  await expect(panel.locator("img[src='x']")).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
  await expect(panel).toContainText(marker);
  await expect(list, "a reply never shows in the main list").not.toContainText(marker);
  await expect(parentMsg.getByTestId("open-thread")).toContainText(/1|repl/i);

  await page.getByTestId("thread-close").click();
  await expect(panel).toHaveCount(0);
  expect(problems).toEqual([]);
});
