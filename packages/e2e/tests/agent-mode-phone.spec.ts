import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// D88 web half, at phone size: the owner's per-room mode switch. The server route is answered here (it lands with the server side);
// this checks the page: the switch is in the room's member list, is at least 44px, sends the right request, and nothing scrolls sideways.
test.use({ viewport: { width: 390, height: 844 } });

test("the owner can switch a room agent to listen only on a phone", async ({ page }) => {
  await signInAsOwner(page.request);
  const list = (await (await page.request.get("/api/conversations")).json()) as { conversations: { id: string; kind: string; memberIds?: string[] }[] };
  const room = list.conversations.find((c) => c.kind === "room" && (c.memberIds ?? []).length > 0);
  test.skip(!room, "this server has no room with an agent");
  const agentId = room!.memberIds![0]!;
  let asked: unknown;
  let mode: "answers" | "listens" = "answers";
  await page.route("**/api/conversations", async (r) => {
    const res = await r.fetch();
    const body = await res.json() as { conversations: { id: string }[] };
    await r.fulfill({ response: res, json: { ...body, conversations: body.conversations.map((c) => c.id === room!.id ? { ...c, agents: [{ name: "x", id: agentId, mode }] } : c) } });
  });
  await page.route(`**/api/conversations/${room!.id}/agents/${agentId}/mode`, async (r) => { asked = r.request().postDataJSON(); mode = (asked as { mode: "answers" | "listens" }).mode; await r.fulfill({ json: {} }); });
  await page.goto(`/c/${room!.id}`);
  await page.getByTestId("member-stack").click();
  const toggle = page.getByTestId("agent-mode-toggle").first();
  await expect(toggle).toHaveText("Listen only");
  expect((await toggle.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await toggle.click();
  await expect(page.getByTestId("agent-mode").first()).toHaveText("listens only", { timeout: 15_000 });
  expect(asked).toEqual({ mode: "listens" });
  await expect(page.getByTestId("agent-mode-toggle").first()).toHaveText("Let it answer");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
});
