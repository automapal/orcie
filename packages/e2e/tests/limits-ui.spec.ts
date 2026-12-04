import { expect, test } from "@playwright/test";
import { CSRF, signInAsOwner } from "./helpers";

// Spec 06.2: the owner pauses one agent and sets its daily limits from Manage in its DM header.
test("Manage, Pause and daily limits: pause shows in the header and holds replies; limits are saved and audited", async ({ page }) => {
  const csrf = (await signInAsOwner(page.request)).csrfToken;
  const name = `Lim${Math.random().toString(36).slice(2, 8)}`;
  const a = await (await page.request.post("/api/agents", { data: { name, providerId: "fake" }, headers: { [CSRF]: csrf } })).json();
  expect((await page.request.put(`/api/agents/${a.id}/autonomy`, { data: { level: "supervised" }, headers: { [CSRF]: csrf } })).status()).toBe(200);
  await page.goto(`/c/${a.dmId}`);
  await page.getByTestId("agent-menu").click();
  await page.getByTestId("menu-limits").click();
  const dlg = page.getByTestId("limits-dialog");
  await expect(dlg.getByTestId("limits-state")).toContainText("working normally");
  await dlg.getByTestId("limits-actions").fill("250");
  await dlg.getByTestId("limits-save").click();
  await expect(dlg.getByTestId("limits-saved")).toHaveText("Limits saved.");
  await dlg.getByTestId("limits-pause").click();
  await expect(dlg.getByTestId("limits-pause")).toHaveText("Resume this agent");
  await page.screenshot({ path: test.info().outputPath("limits.png") });
  await dlg.getByTestId("limits-close").click();
  await expect(page.getByTestId("agent-paused-tag")).toBeVisible();
  // Paused: a message waits, unread.
  await page.getByTestId("composer-input").fill("are you there?");
  await page.getByTestId("composer-input").press("Enter");
  await page.waitForTimeout(800);
  const texts = async () => ((await (await page.request.get(`/api/conversations/${a.dmId}/messages`)).json()).messages as Array<{ senderRole: string }>).map((m) => m.senderRole);
  expect(await texts()).toEqual(["owner"]);
  // Resume: answered once.
  await page.getByTestId("agent-menu").click();
  await page.getByTestId("menu-limits").click();
  await dlg.getByTestId("limits-pause").click();
  await expect(dlg.getByTestId("limits-pause")).toHaveText("Pause this agent");
  await expect.poll(texts).toEqual(["owner", "agent"]);
  const kinds = ((await (await page.request.get("/api/audit?kind=agent.")).json()).entries as Array<{ kind: string; agentId?: string }>).filter((e) => e.agentId === a.id).map((e) => e.kind);
  expect(kinds).toEqual(expect.arrayContaining(["agent.limits", "agent.pause", "agent.resume"]));
});
