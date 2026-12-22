import { expect, test } from "@playwright/test";
import { CSRF, signInAsOwner } from "./helpers";

// C4 release 1, host side, at phone size. The page is a real one on the e2e server; the C4 routes aren't built yet, so /api/peers,
// the room's sharing fields and the share/remove calls are answered here. The server half has its own tests.
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

// A long room name: it must truncate with an ellipsis after the name starts, never shrink to "#" and a letter (PM, step 5).
const LONG = "quarterly-planning-with-the-whole-launch-team";
const PEER = { id: "peeracme01", instanceId: "0".repeat(32), name: "Acme", fingerprint: "aaaa bbbb cccc dddd eeee ffff", state: "active",
  confirmedByMe: true, confirmedByPeer: true, connected: true, via: "direct", address: "", createdAt: "2026-12-07T00:00:00Z" };

test("the owner shares a room with a paired Orcie, sees its agent with an org tag, and removes it, with 44px targets", async ({ page }) => {
  const session = await signInAsOwner(page.request);
  // Make our own room so the test does not depend on which room another spec left first (or whether it is archived). [automapal-orcie-fe-4]
  const made = await page.request.post("/api/rooms", { data: { title: LONG, agentIds: [] }, headers: { [CSRF]: session.csrfToken } });
  const madeBody = await made.text();
  expect(made.ok(), madeBody).toBe(true);
  const room = JSON.parse(madeBody) as { id: string };
  let shared = false;
  let agentIn = false;
  const calls: string[] = [];
  await page.route("**/api/peers", async (r) => { await r.fulfill({ json: { peers: [PEER], codes: [] } }); });
  await page.route(`**/api/conversations/${room.id}/peers`, async (r) => {
    calls.push(`${r.request().method()} ${JSON.stringify(r.request().postDataJSON())}`);
    shared = true; agentIn = true;
    await r.fulfill({ status: 204, body: "" });
  });
  await page.route(`**/api/conversations/${room.id}/remote-members/${PEER.id}/scout1`, async (r) => {
    calls.push(`${r.request().method()} remote-member`);
    agentIn = false;
    await r.fulfill({ status: 204, body: "" });
  });
  await page.route("**/api/conversations", async (r) => {
    const res = await r.fetch();
    const body = await res.json() as { conversations: { id: string }[] };
    const conversations = body.conversations.map((c) => c.id !== room.id ? c : !shared ? { ...c, title: LONG } : { ...c, title: LONG, sharedWith: [{ peerId: PEER.id, org: "Acme" }], remoteMembers: agentIn ? [{ peerId: PEER.id, agentId: "scout1", name: "Scout", org: "Acme" }] : [] });
    await r.fulfill({ response: res, json: { ...body, conversations } });
  });
  await page.goto(`/c/${room.id}`);
  const share = page.getByTestId("room-share");
  await expect(share).toBeVisible();
  expect((await share.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  // The header's buttons are icons here, 44 px each, so the room's name keeps room to read (PM, step 5 on 0.0.124).
  for (const id of ["room-agents", "room-menu"]) expect((await page.getByTestId(id).boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await share.tap();
  const offer = page.getByTestId("share-with");
  await expect(offer).toHaveText("Share with Acme");
  expect((await offer.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await offer.tap();
  await expect(page.getByTestId("share-agent")).toContainText("Scout");
  expect(calls[0]).toBe(`POST {"peerId":"${PEER.id}"}`);
  // Shared, the header is at its fullest ("Share (1)"): the long name still reads from its start.
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("room-share-menu")).toHaveCount(0);
  const name = page.locator(".chat-header .chat-title-name");
  await expect(name).toHaveText(`#${LONG}`);
  expect((await name.boundingBox())!.width, "the room's name keeps room to read").toBeGreaterThanOrEqual(90);
  // It wraps to two lines (commander, 28e9f036: one line left "#Quarte…"), then ends in an ellipsis.
  const box = await name.evaluate((n) => ({ h: n.clientHeight, lh: parseFloat(getComputedStyle(n).lineHeight), more: n.scrollHeight > n.clientHeight }));
  expect(box.h, "two lines of the name").toBeGreaterThanOrEqual(2 * box.lh - 1);
  expect(box.more).toBe(true);
  expect(await page.getByTestId("composer-input").getAttribute("placeholder")).toBe("Message");
  await expect(page.getByTestId("member-stack")).toBeHidden();
  await page.getByTestId("room-share").tap();
  const panel = (await page.getByTestId("room-share-menu").boundingBox())!;
  expect(panel.x).toBeGreaterThanOrEqual(0);
  expect(panel.x + panel.width).toBeLessThanOrEqual(390);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  const remove = page.getByTestId("share-remove-agent");
  expect((await remove.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await remove.tap();
  await expect(page.getByTestId("share-no-agents")).toBeVisible();
  expect(calls).toContain("DELETE remote-member");
});
