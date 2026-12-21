import { expect, test } from "@playwright/test";
import { CSRF, signInAsOwner } from "./helpers";

// #198: "Remove <org> from this room" asks first (Cancel is the default), then calls DELETE …/orcies/:peerId. The route is answered
// here; the server half has its own tests. en and zh-CN, at 1280 and 390.
const PEER = { id: "peeracme01", instanceId: "0".repeat(32), name: "Acme", fingerprint: "aaaa bbbb cccc dddd eeee ffff", state: "active",
  confirmedByMe: true, confirmedByPeer: true, connected: true, via: "direct", address: "", createdAt: "2026-12-07T00:00:00Z" };

for (const [locale, ask, confirmText, cancelText] of [["en", "Remove Acme from this room?", "Remove Acme", "Cancel"], ["zh-CN", "要把 Acme 移出这个房间吗？", "移出 Acme", "取消"]] as const) {
  for (const [w, h] of [[1280, 800], [390, 844]] as const) {
    test(`remove an Orcie from a room, ${locale} at ${w}`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), locale);
      const session = await signInAsOwner(page.request);
      // Own room, so an archived or missing first room left by another spec cannot matter. [automapal-orcie-fe-2]
      const made = await page.request.post("/api/rooms", { data: { title: "Remove Acme", agentIds: [] }, headers: { [CSRF]: session.csrfToken } });
      const madeBody = await made.text();
      expect(made.ok(), madeBody).toBe(true);
      const room = JSON.parse(madeBody) as { id: string };
      let removed = false;
      const calls: string[] = [];
      await page.route("**/api/peers", async (r) => { await r.fulfill({ json: { peers: [PEER], codes: [] } }); });
      await page.route(`**/api/conversations/${room.id}/orcies/${PEER.id}`, async (r) => { calls.push(r.request().method()); removed = true; await r.fulfill({ status: 204, body: "" }); });
      await page.route("**/api/conversations", async (r) => {
        const res = await r.fetch();
        const body = await res.json() as { conversations: { id: string }[] };
        const conversations = body.conversations.map((c) => c.id !== room.id || removed ? c : { ...c, sharedWith: [{ peerId: PEER.id, org: "Acme" }], remoteMembers: [] });
        await r.fulfill({ response: res, json: { ...body, conversations } });
      });
      await page.goto(`/c/${room.id}`);
      await page.getByTestId("room-share").click();
      await page.getByTestId("share-remove-org").click();
      const dlg = page.getByTestId("share-remove-ask");
      await expect(dlg).toContainText(ask);
      await expect(page.getByTestId("share-remove-cancel")).toBeFocused();
      await expect(page.getByTestId("share-remove-cancel")).toHaveText(cancelText);
      // No clipping at this width.
      expect(await dlg.evaluate((n) => n.scrollWidth <= n.clientWidth + 1)).toBe(true);
      await page.getByTestId("share-remove-cancel").click();
      await expect(dlg).toHaveCount(0);
      expect(calls).toEqual([]);
      await page.getByTestId("share-remove-org").click();
      await expect(page.getByTestId("share-remove-confirm")).toHaveText(confirmText);
      await page.getByTestId("share-remove-confirm").click();
      await expect(page.getByTestId("share-org")).toHaveCount(0);
      expect(calls).toEqual(["DELETE"]);
    });
  }
}
