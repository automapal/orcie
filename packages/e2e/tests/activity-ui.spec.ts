import { expect, test } from "@playwright/test";
import { CSRF, ECHO_DM, raw, serviceToken, signInAsOwner } from "./helpers";

// U11 tool-call feed: echo runs tools through the fake provider; the owner sees each call on the audit page's Tool calls
// tab with its summary and how it ended, filters by agent, and opens the conversation. A remember note never shows.

const control = (method: string, route: string, body?: unknown) => raw(method, route, { authorization: `Bearer ${serviceToken()}` }, body === undefined ? undefined : JSON.stringify(body));
const letters = () => Array.from({ length: 6 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");

test("tool calls show on the audit page's Tool calls tab", async ({ page }) => {
  const session = await signInAsOwner(page.request);
  const tag = letters();
  expect((await control("POST", "/api/test/script", { replies: [{ text: "done", tools: [
    { name: "remember", args: { text: `secret note ${tag}` } },
    { name: "remind_me", args: { in: "3h", note: `look again ${tag}` } },
  ] }] })).status).toBe(200);
  await page.request.post(`/api/conversations/${ECHO_DM}/messages`, { data: { text: `use your tools ${tag}`, clientMessageId: `ac-${tag}` }, headers: { [CSRF]: session.csrfToken } });
  await expect.poll(async () => ((await (await page.request.get("/api/activity?agentId=echo&limit=20")).json()) as { entries: { tool: string; endedAt?: string }[] }).entries.filter((x) => x.endedAt).length, { timeout: 10_000 }).toBeGreaterThanOrEqual(2);

  await page.goto("/audit");
  await page.getByTestId("audit-tab-calls").click();
  const feed = page.getByTestId("activity-feed");
  await expect(feed.getByTestId("activity-row").first()).toBeVisible();
  await expect(feed).not.toContainText(`secret note ${tag}`);
  await page.getByTestId("activity-agent").selectOption("echo");
  const rows = feed.getByTestId("activity-row");
  await expect(rows.first()).toBeVisible();
  await expect.poll(async () => (await rows.evaluateAll((els) => els.map((e) => e.getAttribute("data-state")))).every((st) => ["ok", "failed", "running", "interrupted"].includes(st ?? ""))).toBe(true);
  await expect(feed.locator('[data-testid="activity-row"][data-state="ok"]').first()).toContainText("worked");
  await page.screenshot({ path: test.info().outputPath("activity-1280.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: test.info().outputPath("activity-390.png") });
  await page.setViewportSize({ width: 1280, height: 800 });
  await rows.first().getByTestId("activity-conversation").click();
  await expect(page).toHaveURL(new RegExp(`/c/${ECHO_DM}$`));

  // L3: the same calls sit under echo's reply in the DM, closed until opened.
  const reply = page.getByTestId("message").filter({ has: page.getByTestId("tool-calls") }).last();
  await expect(reply.getByTestId("tool-calls")).toContainText("2 tool calls");
  await reply.getByTestId("tool-calls").locator("summary").click();
  await expect(reply.getByTestId("tool-call")).toHaveCount(2);
  await expect(reply.getByTestId("tool-call").first()).toContainText("remember");
  await expect(reply).not.toContainText(`secret note ${tag}`);
  await page.screenshot({ path: test.info().outputPath("calls-1280.png") });

  // D77: a finished call's input and output open on demand, as plain text with the not-checked label; also at 390.
  const remind = reply.getByTestId("tool-call").filter({ hasText: "remind_me" });
  await remind.getByTestId("call-detail-toggle").click();
  const box = remind.getByTestId("call-detail");
  await expect(box.getByTestId("call-input")).toContainText(`look again ${tag}`);
  await expect(box.getByTestId("call-detail-trust")).toContainText("hasn't checked it");
  await expect(box.getByTestId("call-output")).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await remind.scrollIntoViewIfNeeded();
  // Layout is read until it holds after the resize: one read raced the re-layout under release load [automapal-orcie-be-3].
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), { message: "no sideways scroll with a call's detail open at 390" }).toBeLessThanOrEqual(0);
  await expect.poll(async () => (await remind.getByTestId("call-detail-toggle").boundingBox())?.height ?? 0, { message: "the toggle is a 44 px tap target on a phone" }).toBeGreaterThanOrEqual(44);
  await page.screenshot({ path: test.info().outputPath("call-detail-390.png") });
  await page.setViewportSize({ width: 1280, height: 800 });
});

// D150: a provider-run command that exited non-zero shows dsh's exit pill ("exit code 2") instead of "worked"; a failed Read
// shows the first line of its own result text in place of its summary; and their own input and result text open on demand
// (arguments indented like dsh's formatToolBody), redacted like a platform call's.
test("an exit code shows on the row and a provider call's input and output open as detail", async ({ page }) => {
  const session = await signInAsOwner(page.request);
  const tag = letters();
  expect((await control("POST", "/api/test/script", { replies: [{ text: "done", tools: [
    { name: "Read", args: {}, end: "error", input: JSON.stringify({ file_path: `src/${tag}.ts` }), output: `ENOENT: no such file ${tag}\n    at fs`, errorSummary: `ENOENT: no such file ${tag}` },
    { name: "Bash", args: {}, end: "error", input: JSON.stringify({ command: `make check ${tag}`, description: `Run the ${tag} check` }), output: `error line ${tag}\n[exit code: 2]`, exitCode: 2 },
  ] }] })).status).toBe(200);
  await page.request.post(`/api/conversations/${ECHO_DM}/messages`, { data: { text: `run the check ${tag}`, clientMessageId: `d150-${tag}` }, headers: { [CSRF]: session.csrfToken } });
  await expect.poll(async () => ((await (await page.request.get("/api/activity?agentId=echo&limit=20")).json()) as { entries: { tool: string; endedAt?: string; exitCode?: number }[] }).entries.filter((x) => x.endedAt && x.tool === "Bash" && x.exitCode === 2).length, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);

  await page.goto(`/c/${ECHO_DM}`);
  const reply = page.getByTestId("message").filter({ has: page.getByTestId("tool-calls") }).last();
  await reply.getByTestId("tool-calls").locator("summary").click();
  const read = reply.getByTestId("tool-call").filter({ hasText: "Read" });
  await expect(read).toContainText(`ENOENT: no such file ${tag}`);
  await expect(read).not.toContainText(`src/${tag}.ts`);
  await read.getByTestId("call-detail-toggle").click();
  await expect(read.getByTestId("call-input")).toContainText(`"file_path": "src/${tag}.ts"`);
  await expect(read.getByTestId("call-output")).toContainText(`ENOENT: no such file ${tag}`);
  const call = reply.getByTestId("tool-call").filter({ hasText: "Bash" });
  await expect(call).toContainText("Bash");
  await expect(call).toContainText("exit code 2");
  await expect(call).not.toContainText("worked");
  await call.getByTestId("call-detail-toggle").click();
  const box = call.getByTestId("call-detail");
  await expect(box.getByTestId("call-input")).toContainText(`make check ${tag}`);
  await expect(box.getByTestId("call-output")).toContainText(`error line ${tag}`);
  await page.screenshot({ path: test.info().outputPath("exit-code-1280.png") });
  await page.setViewportSize({ width: 390, height: 844 });
  await call.scrollIntoViewIfNeeded();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), { message: "no sideways scroll with an exit-code call open at 390" }).toBeLessThanOrEqual(0);
  await page.screenshot({ path: test.info().outputPath("exit-code-390.png") });
  await page.setViewportSize({ width: 1280, height: 800 });
});
