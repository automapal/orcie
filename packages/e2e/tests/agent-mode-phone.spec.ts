import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// D88 web half, at phone size: the owner's per-room mode switch. The server route is answered here (it lands with the server side);
// this checks the page: the switch is in the room's member list, is at least 44px, sends the right request, and nothing scrolls sideways.
test.use({ viewport: { width: 390, height: 844 } });

test("the owner can switch a room agent to listen only on a phone", async ({ page }) => {
  await signInAsOwner(page.request);
  const list = (await (await page.request.get("/api/conversations")).json()) as { conversations: { id: string; kind: string }[] };
  const room = list.conversations.find((c) => c.kind === "room");
  const agent = ((await (await page.request.get("/api/agents")).json()) as { agents: { id: string; name: string }[] }).agents[0];
  test.skip(!room || !agent, "this server has no room or no agent");
  // The room's member list is made from the agent list and the room's memberIds; the page is real, the room's members are set here.
  const agentId = agent!.id;
  let asked: unknown;
  let mode: "answers" | "listens" = "answers";
  await page.route("**/api/conversations", async (r) => {
    const res = await r.fetch();
    const body = await res.json() as { conversations: { id: string }[] };
    await r.fulfill({ response: res, json: { ...body, conversations: body.conversations.map((c) => c.id === room!.id ? { ...c, memberIds: [agentId], agents: [{ name: agent!.name, id: agentId, mode }] } : c) } });
  });
  await page.route(`**/api/conversations/${room!.id}/agents/${agentId}/mode`, async (r) => { asked = r.request().postDataJSON(); mode = (asked as { mode: "answers" | "listens" }).mode; await r.fulfill({ json: {} }); });
  await page.goto(`/c/${room!.id}`);
  await page.getByTestId("member-stack").click();
  const toggle = page.getByTestId("agent-mode-toggle").first();
  await expect(toggle).toHaveText("Listen only");
  expect((await toggle.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await toggle.click();
  await expect(page.getByTestId("agent-mode").first()).toContainText("replies only when you @mention it", { timeout: 15_000 });
  expect(asked).toEqual({ mode: "listens" });
  await expect(page.getByTestId("agent-mode-toggle").first()).toHaveText("Let it answer");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
});
