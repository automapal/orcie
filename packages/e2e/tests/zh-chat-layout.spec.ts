import { expect, test, type Locator, type Page } from "@playwright/test";
import { CSRF, signInAsOwner } from "./helpers";

// #356 [automapal-orcie-fe-3]: the chat, member list and thread in zh-CN, dark, at 390 and 1280. A long room name, a long agent
// name and a long URL in a thread parent: the member list's 资料 stays on one line, the URL stays inside the thread panel, and the
// room name wraps to two lines rather than being cut to one with a thread open.
const tag = Date.now().toString(36);
// One long segment, like a commit hash in a link: it has no slash or hyphen to break at.
const url = `https://example.com/c/9f3b2a7c41d0e8b6a5f2c9d7e1b4a8c3f6d2e9b0${tag}`;
let roomId = "";
let parentSeq = 0;

test.beforeAll(async ({ request }) => {
  const s = await signInAsOwner(request);
  const headers = { [CSRF]: s.csrfToken };
  const ids: string[] = [];
  for (const name of [`ada-long-agent-name-${tag}`, `bo-${tag}`]) {
    const r = await request.post("/api/agents", { data: { name, providerId: "fake" }, headers });
    ids.push(((await r.json()) as { id: string }).id);
  }
  const r = await request.post("/api/rooms", { data: { title: `发布计划讨论室，标题很长很长很长很长 ${tag}`, agentIds: ids }, headers });
  roomId = ((await r.json()) as { id: string }).id;
  const p = await request.post(`/api/conversations/${roomId}/messages`, { data: { text: `这是一条比较长的中文消息。${url}`, clientMessageId: `zl-${tag}` }, headers });
  parentSeq = ((await p.json()) as { message: { seq: number } }).message.seq;
  await request.post(`/api/conversations/${roomId}/messages`, { data: { text: "回复在话题里", clientMessageId: `zl-${tag}-r`, parentSeq }, headers });
});

async function open(page: Page, width: number) {
  await page.setViewportSize({ width, height: width < 700 ? 844 : 800 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.addInitScript(() => localStorage.setItem("orcie.locale", "zh-CN"));
  await signInAsOwner(page.request);
  await page.goto(`/c/${roomId}`);
  await expect(page.getByTestId("chat-title-name")).toBeVisible();
}

/** Opens the thread under the parent by its "1 条回复" link. */
async function openThread(page: Page) {
  await page.getByTestId("message").filter({ hasText: tag }).first().getByTestId("open-thread").click();
  await expect(page.getByTestId("thread-panel")).toBeVisible();
}

/** How many lines the element's text takes. */
const lines = (l: Locator) => l.evaluate((e) => {
  const r = document.createRange(); r.selectNodeContents(e);
  return new Set(Array.from(r.getClientRects()).filter((x) => x.width > 1).map((x) => Math.round(x.top))).size;
});

for (const width of [390, 1280]) {
  test(`zh-CN dark ${width}: the thread parent's URL stays inside the panel`, async ({ page }) => {
    await open(page, width);
    await openThread(page);
    const parent = page.getByTestId("thread-parent");
    await expect(parent).toContainText(tag);
    const over = await parent.evaluate((e) => e.scrollWidth - e.clientWidth);
    expect(over).toBeLessThanOrEqual(1);
    await page.screenshot({ path: test.info().outputPath(`thread-${width}.png`) });
  });
}

test("zh-CN dark 1280: 资料 in the member list is on one line", async ({ page }) => {
  await open(page, 1280);
  await page.getByTestId("member-stack").click();
  const profile = page.getByTestId("member-profile").first();
  await expect(profile).toHaveText("资料");
  expect(await lines(profile)).toBe(1);
  await page.screenshot({ path: test.info().outputPath("members-1280.png") });
});

test("zh-CN dark 1280: with a thread open the room name wraps to two lines, not one cut line", async ({ page }) => {
  await open(page, 1280);
  await openThread(page);
  const name = page.getByTestId("chat-title-name");
  expect(await lines(name)).toBe(2);
  // The second line shows the end of the name: nothing is hidden past it.
  expect(await name.evaluate((e) => e.scrollHeight - e.clientHeight)).toBeLessThanOrEqual(1);
});
