import { expect, test } from "@playwright/test";
import { CSRF, raw, serviceToken, signInAsOwner } from "./helpers";

// U7 reminders and promises page: echo sets a reminder and two promises (one past due), the owner sees them on
// /reminders and from echo's agent menu, the overdue promise is marked, and cancelling the reminder takes two clicks.

const control = (method: string, route: string, body?: unknown) => raw(method, route, { authorization: `Bearer ${serviceToken()}` }, body === undefined ? undefined : JSON.stringify(body));
const letters = () => Array.from({ length: 6 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");

test("reminders and promises show per agent; overdue is marked; a reminder can be cancelled", async ({ page }) => {
  const session = await signInAsOwner(page.request);
  const tag = letters();
  // A hired agent, not echo: echo's journal holds other specs' unreviewed lines, which taint its turns since D93 (gated tools refused).
  const agent = (await (await page.request.post("/api/agents", { data: { name: `Rem${tag}`, providerId: "fake" }, headers: { [CSRF]: session.csrfToken } })).json()) as { id: string; dmId: string };
  const past = new Date(Date.now() - 3600_000).toISOString();
  expect((await control("POST", "/api/test/script", { replies: [{ text: "noted", tools: [
    { name: "remind_me", args: { in: "2h", note: `check the build ${tag}` } },
    { name: "promise_add", args: { text: `send the notes ${tag}`, due: past } },
    { name: "promise_add", args: { text: `tidy the docs ${tag}` } },
  ] }] })).status).toBe(200);
  await page.request.post(`/api/conversations/${agent.dmId}/messages`, { data: { text: "plan your day", clientMessageId: `rm-${tag}` }, headers: { [CSRF]: session.csrfToken } });
  await expect.poll(async () => ((await (await page.request.get(`/api/promises?agentId=${agent.id}`)).json()) as { promises: { text: string }[] }).promises.filter((p) => p.text.endsWith(tag)).length, { timeout: 10_000 }).toBe(2);

  await page.goto(`/c/${agent.dmId}`);
  await page.getByTestId("agent-menu").click();
  await page.getByTestId("menu-reminders").click();
  await expect(page).toHaveURL(new RegExp(`/reminders/${agent.id}$`));
  const notes = page.locator('[data-testid="promise-row"]', { hasText: `send the notes ${tag}` });
  await expect(notes).toHaveAttribute("data-overdue", "true");
  await expect(page.locator('[data-testid="promise-row"]', { hasText: `tidy the docs ${tag}` })).toContainText("no due date");
  const rem = page.locator('[data-testid="reminder-row"]', { hasText: `check the build ${tag}` });
  // The relative time depends on the server clock, which other specs move ahead; only check it is pending.
  await expect(rem).toHaveAttribute("data-state", "pending");
  await page.screenshot({ path: test.info().outputPath("reminders-1280.png"), fullPage: true });

  await rem.getByTestId("reminder-cancel").click();
  await rem.getByTestId("reminder-cancel-confirm").click();
  await expect(rem).toHaveCount(0);
  await page.getByTestId("plans-all").check();
  await expect(page.locator('[data-testid="reminder-row"][data-state="cancelled"]', { hasText: `check the build ${tag}` })).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/reminders");
  await expect(page.getByTestId("reminders-page")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("reminders-390.png") });
});
