import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// C3 #359, host side: the host owner's room view shows each remote agent's live state (dot) and the tool label only, in the
// header member list and the Share panel; idle or absent state shows no words. The frames, TTL and refusals have their own
// server tests; here the room view's owner-only C4 fields are answered by route mocks.
type Remote = { peerId: string; agentId: string; name: string; org: string; state?: "idle" | "working" | "browsing"; tool?: string };
const PEER = { id: "peeracme01", instanceId: "0".repeat(32), name: "Acme", fingerprint: "aaaa bbbb cccc dddd eeee ffff", state: "active",
  confirmedByMe: true, confirmedByPeer: true, connected: true, via: "direct", address: "", createdAt: "2026-12-07T00:00:00Z" };

test("the host sees each remote agent's live state and tool label, never its work", async ({ page }) => {
  await signInAsOwner(page.request);
  const list = (await (await page.request.get("/api/conversations")).json()) as { conversations: { id: string; kind: string }[] };
  const room = list.conversations.find((c) => c.kind === "room");
  test.skip(!room, "this server has no room");
  const remoteMembers: Remote[] = [
    { peerId: PEER.id, agentId: "scout1", name: "Scout", org: "Acme", state: "working", tool: "bash" },
    { peerId: PEER.id, agentId: "read1", name: "Reader", org: "Acme", state: "browsing" },
    { peerId: PEER.id, agentId: "rest1", name: "Resting", org: "Acme" },
  ];
  await page.route("**/api/peers", async (r) => { await r.fulfill({ json: { peers: [PEER], codes: [] } }); });
  await page.route("**/api/conversations", async (r) => {
    if (r.request().method() !== "GET") return r.fallback();
    const res = await r.fetch();
    const body = await res.json() as { conversations: { id: string }[] };
    const conversations = body.conversations.map((c) => c.id === room!.id
      ? { ...c, sharedWith: [{ peerId: PEER.id, org: "Acme" }], remoteMembers } : c);
    await r.fulfill({ response: res, json: { ...body, conversations } });
  });
  await page.goto(`/c/${room!.id}`);
  await page.getByTestId("member-stack").click();
  const rows = page.getByTestId("member-row");
  const scout = rows.filter({ hasText: "Scout" });
  await expect(scout).toBeVisible();
  await expect(scout.locator('[data-testid="status-dot"]')).toHaveAttribute("data-status", "working");
  await expect(scout.getByTestId("member-tool")).toHaveText("Bash");
  await expect(scout).toContainText("from Acme");
  // A remote member has no local profile button (it isn't one of this Orcie's agents).
  await expect(scout.getByTestId("member-profile")).toHaveCount(0);
  const reader = rows.filter({ hasText: "Reader" });
  await expect(reader.locator('[data-testid="status-dot"]')).toHaveAttribute("data-status", "browsing");
  await expect(reader.getByTestId("member-tool")).toHaveText("Browsing…");
  const resting = rows.filter({ hasText: "Resting" });
  await expect(resting.locator('[data-testid="status-dot"]')).toHaveAttribute("data-status", "idle");
  await expect(resting.getByTestId("member-tool")).toHaveCount(0);
  // The Share panel lists the same remote agents with their live dot and tool label.
  await page.getByTestId("member-stack").click();
  await page.getByTestId("room-share").click();
  const agents = page.getByTestId("share-agent");
  await expect(agents).toHaveCount(3);
  const scoutShare = agents.filter({ hasText: "Scout" });
  await expect(scoutShare.locator('[data-testid="status-dot"]')).toHaveAttribute("data-status", "working");
  await expect(scoutShare.getByTestId("share-agent-activity")).toHaveText("Bash");
  const readerShare = agents.filter({ hasText: "Reader" });
  await expect(readerShare.locator('[data-testid="status-dot"]')).toHaveAttribute("data-status", "browsing");
  await expect(readerShare.getByTestId("share-agent-activity")).toHaveText("Browsing…");
  const restingShare = agents.filter({ hasText: "Resting" });
  await expect(restingShare.locator('[data-testid="status-dot"]')).toHaveAttribute("data-status", "idle");
  await expect(restingShare.getByTestId("share-agent-activity")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
});
