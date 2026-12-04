import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// U12 first-run path on the home screen: each step is checked off from the server's live state. Screenshot for review.

test("home shows Get started with steps checked off from live state", async ({ page }) => {
  await signInAsOwner(page.request);
  await page.goto("/");
  const gs = page.getByTestId("get-started");
  await expect(gs).toBeVisible();
  await expect(page.getByTestId("gs-step").first()).toBeVisible();
  // Each step matches the server's state, whatever earlier tests left behind.
  const agents = ((await (await page.request.get("/api/agents")).json()) as { agents: { role: string }[] }).agents;
  const convs = ((await (await page.request.get("/api/conversations")).json()) as { conversations: { kind: string; memberIds: string[]; lastSeq: number }[] }).conversations;
  const rooms = convs.filter((c) => c.kind === "room" && c.memberIds.length > 0);
  const step = (id: string) => page.locator(`[data-testid="gs-step"][data-step="${id}"]`);
  await expect(step("hire")).toHaveAttribute("data-done", String(agents.some((a) => a.role !== "hr")));
  await expect(step("room")).toHaveAttribute("data-done", String(rooms.length > 0));
  await expect(step("message")).toHaveAttribute("data-done", String(rooms.some((r) => r.lastSeq > 0)));
  await page.screenshot({ path: test.info().outputPath("get-started-1280.png"), fullPage: true });
  await page.getByTestId("gs-org").click();
  await expect(page).toHaveURL(/\/org$/);
});
