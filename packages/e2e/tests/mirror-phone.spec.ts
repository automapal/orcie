import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// A shared room mirrored from another Orcie, at phone size, answered by route mocks. The server side (frames, stamping, refusals)
// has its own tests; this checks the page: the D105 message box (text only, posts to the mirror id), the two controls are tappable, the ended line, no sideways scroll.
test.use({ viewport: { width: 390, height: 844 } });

type Mirror = { hostOrg: string; state: "active" | "ended"; ended?: string; agents: { agentId: string; name: string }[]; hostActivity: { agentId: string; state: "idle" | "working" | "browsing"; tool?: string; name?: string }[] };

async function mirrorRoom(page: import("@playwright/test").Page, mirror: () => Mirror) {
  await signInAsOwner(page.request);
  const list = (await (await page.request.get("/api/conversations")).json()) as { conversations: { id: string; kind: string }[] };
  const room = list.conversations.find((c) => c.kind === "room");
  test.skip(!room, "this server has no room");
  await page.route("**/api/conversations", async (r) => {
    if (r.request().method() !== "GET") return r.fallback();
    const res = await r.fetch();
    const body = await res.json() as { conversations: { id: string }[] };
    await r.fulfill({ response: res, json: { ...body, conversations: body.conversations.map((c) => (c.id === room!.id ? { ...c, mirror: mirror() } : c)) } });
  });
  return room!;
}

test("a mirror has a message box, a tappable Add my agent and Leave, and no sideways scroll", async ({ page }) => {
  let m: Mirror = { hostOrg: "Acme", hostActivity: [], state: "active", agents: [] };
  const room = await mirrorRoom(page, () => m);
  let added: unknown; let removed = false; let left = false;
  const agents = (await (await page.request.get("/api/agents")).json()) as { agents: { id: string; name: string }[] };
  test.skip(agents.agents.length === 0, "this server has no agent");
  const mine = agents.agents[0]!;
  await page.route(`**/api/conversations/${room.id}/mirror/agents`, async (r) => { added = r.request().postDataJSON(); m = { ...m, agents: [{ agentId: mine.id, name: mine.name }] }; await r.fulfill({ json: {} }); });
  await page.route(`**/api/conversations/${room.id}/mirror/agents/${mine.id}`, async (r) => { removed = r.request().method() === "DELETE"; m = { ...m, agents: [] }; await r.fulfill({ json: {} }); });
  let posted: Record<string, unknown> | undefined;
  await page.route(`**/api/conversations/${room.id}/messages**`, async (r) => {
    if (r.request().method() === "GET") return r.fulfill({ json: { messages: [] } }); // an empty mirror, whatever earlier specs posted in this room
    if (r.request().method() !== "POST") return r.fallback();
    posted = r.request().postDataJSON() as Record<string, unknown>;
    await r.fulfill({ status: 409, json: { error: "x", code: "room_post_rate" } });
  });
  await page.route(`**/api/conversations/${room.id}/mirror/leave`, async (r) => { left = true; m = { ...m, state: "ended", ended: "left" }; await r.fulfill({ json: {} }); });
  await page.goto(`/c/${room.id}`);
  const bar = page.getByTestId("mirror-bar");
  await expect(bar).toBeVisible();
  await expect(page.getByTestId("mirror-line")).toContainText("Shared room from Acme");
  await expect(page.getByTestId("mirror-line")).toContainText("marked as from your Orcie");
  await expect(page.getByTestId("mirror-line")).toContainText("Add your agents from ⋯ → Agents in this room…");
  // The bar is a compact notice: no standing button row above the composer.
  for (const id of ["mirror-add", "mirror-leave", "mirror-controls", "mirror-added"]) await expect(page.getByTestId(id)).toHaveCount(0);
  expect((await page.getByTestId("mirror-line").boundingBox())!.height).toBeLessThanOrEqual(64);
  // The host's room controls (+ Add, Share, rename, archive) are not the guest owner's to use; the guest gets the mirror menu.
  await expect(page.getByTestId("room-agents")).toHaveCount(0);
  await expect(page.locator(".chat-header")).toContainText("Shared from Acme");
  expect((await page.getByTestId("mirror-menu").boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await expect(page.getByTestId("empty-conversation")).not.toContainText("Use + Add");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  // D105: the guest owner posts text only (no file button); a refusal stays as "Not sent" with the reason.
  const box = page.getByTestId("mirror-composer-input");
  await expect(box).toBeVisible();
  await expect(page.getByTestId("mirror-composer-attach")).toHaveCount(0);
  await box.fill("Hello from the guest");
  await box.press("Enter");
  await expect.poll(() => posted?.["text"]).toBe("Hello from the guest");
  expect(Object.keys(posted!).sort()).toEqual(["clientMessageId", "text"]);
  await expect(page.getByTestId("pending-reason")).toHaveText("Not sent. Too many messages to this shared room. Wait a minute, then retry.");
  // The room-header menu item "Agents in this room…" opens the add/remove/leave controls.
  await page.getByTestId("mirror-menu").click();
  const agentsItem = page.getByTestId("mirror-menu-agents");
  await expect(agentsItem).toHaveText("Agents in this room…");
  expect((await agentsItem.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await agentsItem.click();
  await expect(page.getByTestId("mirror-controls")).toBeVisible();
  for (const id of ["mirror-add", "mirror-leave"]) expect((await page.getByTestId(id).boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await page.getByTestId("mirror-add").click();
  await page.getByLabel(mine.name, { exact: true }).first().click();
  await expect.poll(() => added).toEqual({ agentId: mine.id });
  const rm = page.getByTestId("mirror-remove");
  await expect(rm).toHaveCount(1);
  await page.getByTestId("mirror-less").click();
  await expect(page.getByTestId("mirror-controls")).toHaveCount(0);
  await expect(page.getByTestId("mirror-line")).toContainText("Shared room from Acme");
  await expect(page.getByTestId("mirror-line")).toContainText(`Your agents here: ${mine.name}`);
  await expect(page.getByTestId("mirror-line")).not.toContainText("Add your agents from");
  expect((await page.getByTestId("mirror-line").boundingBox())!.height).toBeLessThanOrEqual(64);
  await page.getByTestId("mirror-menu").click();
  await page.getByTestId("mirror-menu-agents").click();
  expect((await rm.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await rm.click();
  await expect.poll(() => removed).toBe(true);
  await expect(page.getByTestId("mirror-remove")).toHaveCount(0);
  await page.getByTestId("mirror-leave").click();
  await expect.poll(() => left).toBe(true);
  await expect(page.getByTestId("mirror-line")).toContainText("You left this shared room");
  await expect(page.getByTestId("mirror-add")).toHaveCount(0);
  await expect(page.getByTestId("mirror-leave")).toHaveCount(0);
  await expect(page.getByTestId("mirror-menu")).toHaveCount(0);
  await expect(page.getByTestId("mirror-composer-input")).toHaveCount(0);
});
