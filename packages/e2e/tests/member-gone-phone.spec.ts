import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// A member whose open room is taken away, at phone size. The page is a real one on the e2e server; only /api/session (as a member who may
// post) and /api/conversations (the room dropped after load) are answered here, as in vm-ui.spec.ts. The server side of removing a room has its own tests.
test.use({ viewport: { width: 390, height: 844 } });

test("a member whose open room is taken away sees why in the sidebar, with a Dismiss they can hit", async ({ page }) => {
  await signInAsOwner(page.request);
  const list = (await (await page.request.get("/api/conversations")).json()) as { conversations: { id: string; kind: string; title: string }[] };
  const room = list.conversations.find((c) => c.kind === "room");
  test.skip(!room, "this server has no room to take away");
  let dropped = false;
  await page.route("**/api/session", async (r) => {
    const res = await r.fetch();
    const body = await res.json() as Record<string, unknown>;
    await r.fulfill({ response: res, json: { ...body, role: "member", status: "approved", canSend: true, secondFactorRequired: false } });
  });
  await page.route("**/api/conversations", async (r) => {
    const res = await r.fetch();
    const body = await res.json() as { conversations: { id: string }[] };
    await r.fulfill({ response: res, json: { ...body, conversations: dropped ? body.conversations.filter((c) => c.id !== room!.id) : body.conversations } });
  });
  await page.goto(`/c/${room!.id}`);
  await expect(page.getByTestId("composer-input")).toBeVisible();
  await expect(page.getByTestId("member-notice")).toHaveCount(0);
  dropped = true;
  // The page looks at the room list again on its 5-second check.
  await expect(page.getByTestId("member-notice")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("member-notice")).toContainText("The owner no longer shares this room with you.");
  const dismiss = page.getByTestId("member-notice-dismiss");
  expect((await dismiss.boundingBox())!.height).toBeGreaterThanOrEqual(40);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  await dismiss.click();
  await expect(page.getByTestId("member-notice")).toHaveCount(0);
});
