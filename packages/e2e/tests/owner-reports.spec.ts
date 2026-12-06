import { expect, test } from "@playwright/test";
import { CSRF, ECHO_DM, raw, serviceToken, signInAsOwner } from "./helpers";

// QA: the owner's screenshot of 2026-12-05 17:57. A thread reply got no answer, and the reminder that fired showed only
// "A system notice." Both are checked here through the page, as the owner meets them.

const control = (method: string, route: string, body?: unknown) => raw(method, route, { authorization: `Bearer ${serviceToken()}` }, body === undefined ? undefined : JSON.stringify(body));
test.beforeEach(async () => { expect((await control("POST", "/api/test/reset")).status).toBe(200); });

test("a failed turn's own words reach the owner, never the placeholder 'A system notice.'", async ({ page, context }) => {
  await signInAsOwner(context.request);
  expect((await control("POST", "/api/test/script", { replies: [{ fail: "transient" }] })).status).toBe(200);
  await page.goto(`/c/${ECHO_DM}`);
  const text = `please fail ${Date.now()}`;
  await page.getByTestId("composer-input").fill(text);
  await page.getByTestId("composer-send").click();
  const list = page.getByTestId("message-list");
  await expect(list).toContainText("could not answer", { timeout: 15_000 });
  await expect(list).not.toContainText("A system notice.");
});

// Fails until backend's a9e6899 (a thread reply wakes the agent and the answer goes to the same thread) is on main: then drop test.fail.
test("a reply in the thread panel wakes the agent, and its answer shows in the panel, not in the main list", async ({ page, context }) => {
  test.fail(true, "a thread reply doesn't wake the agent yet (backend a9e6899)");
  const s = await signInAsOwner(context.request);
  // The parent, posted over the API, and its echo answer.
  const post = (data: object) => context.request.post(`/api/conversations/${ECHO_DM}/messages`, { data, headers: { [CSRF]: s.csrfToken } });
  const parentText = `thread parent ${Date.now()}`;
  const parent = await post({ text: parentText, clientMessageId: `p-${Date.now()}` });
  const parentSeq = ((await parent.json()) as { message: { seq: number } }).message.seq;
  await page.goto(`/c/${ECHO_DM}`);
  const list = page.getByTestId("message-list");
  await expect(list).toContainText(`echo: ${parentText}`, { timeout: 15_000 });

  const parentMsg = page.getByTestId("message").filter({ hasText: parentText }).first();
  await parentMsg.hover();
  await parentMsg.getByTestId("open-thread").click();
  const panel = page.getByTestId("thread-panel");
  await expect(panel).toBeVisible();

  const marker = `threadask${Date.now()}`;
  await page.getByTestId("thread-composer-input").fill(marker);
  await page.getByTestId("thread-composer-send").click();
  await expect(panel, "the owner's reply shows in the panel").toContainText(marker);
  await expect(panel, "the agent answered inside the thread").toContainText(`echo: ${marker}`, { timeout: 15_000 });
  await expect(list, "neither the reply nor its answer shows in the main list").not.toContainText(marker);
  // Over the API too: both are in the thread.
  const thread = JSON.stringify(await (await context.request.get(`/api/conversations/${ECHO_DM}/threads/${parentSeq}`)).json());
  expect(thread).toContain(`echo: ${marker}`);
});
