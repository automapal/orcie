import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #198 C4 invite-pending: an unsolicited room.invite waits on the guest's Needs you page as a kind=invite card with the
// host's org list, the claim caveat, the fingerprint, and Accept / Decline (POST /api/peers/rooms/pending/:id/answer).
// The server half has its own tests; the pending list and answer route are answered here.
const invite = {
  id: 21, kind: "invite", identifier: "alpha.user.orcie.automapal.com", roomId: "r_host_1", title: "Plans",
  org: "Alpha Co", orgs: ["Alpha Co", "Gamma Ltd", "Delta Inc"], fingerprint: "AB12 CD34 EF56 7890", paired: false,
  createdAt: "2026-12-21T10:00:00Z", expiresAt: "2026-12-28T10:00:00Z",
};

for (const loc of ["en", "zh-CN"] as const) for (const [width, height] of [[1280, 800], [390, 844]] as const) {
  test(`a guest room invite shows consent, orgs, fingerprint and Accept/Decline (${loc}, ${width})`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), loc);
    await signInAsOwner(page.request);
    // The e2e server has no cloud profile, so features.invites is off there; turn it on (the pending room list depends on it).
    await page.route("**/api/session", async (r) => {
      if (r.request().method() !== "GET") return r.fallback();
      const res = await r.fetch();
      const body = await res.json() as { features?: Record<string, unknown> };
      await r.fulfill({ response: res, json: { ...body, features: { ...(body.features ?? {}), invites: true } } });
    });
    let pending = [invite];
    const answers: unknown[] = [];
    await page.route("**/api/peers/rooms/pending", async (r) => {
      if (r.request().method() === "GET") await r.fulfill({ json: { pending } });
      else await r.continue();
    });
    await page.route("**/api/peers/rooms/pending/21/answer", async (r) => {
      answers.push(r.request().postDataJSON());
      pending = [];
      await r.fulfill({ json: { ok: true } });
    });
    await page.goto("/needs");
    const row = page.getByTestId("room-pending-row");
    await expect(row).toBeVisible();
    await expect(row).toHaveAttribute("data-kind", "invite");
    await expect(row).toContainText(loc === "zh-CN"
      ? "Alpha Co (alpha.user.orcie.automapal.com) 邀请你加入房间“Plans”。"
      : "Alpha Co (alpha.user.orcie.automapal.com) invites you to the room “Plans”.");
    await expect(page.getByTestId("room-pending-consent")).toHaveText(loc === "zh-CN"
      ? "Alpha Co, Gamma Ltd, Delta Inc 的成员及其 Orcie 从现在起将看到此房间中的每条消息。该名单由房主发送，我们无法核实。"
      : "People at Alpha Co, Gamma Ltd, Delta Inc and their Orcies will see every message in this room from now on. The host sent this list; we can’t verify it.");
    await expect(page.getByTestId("room-pending-pairs")).toHaveText(loc === "zh-CN"
      ? "这也会将你的 Orcie 与 Alpha Co 配对。" : "This also pairs your Orcie with Alpha Co.");
    await expect(page.getByTestId("room-pending-fingerprint")).toContainText("AB12 CD34 EF56 7890");
    await expect(page.getByTestId("room-pending-accept")).toHaveText(loc === "zh-CN" ? "接受" : "Accept");
    await expect(page.getByTestId("room-pending-decline")).toHaveText(loc === "zh-CN" ? "拒绝" : "Decline");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    await row.scrollIntoViewIfNeeded();
    await expect(row).toBeInViewport();
    await page.screenshot({ path: test.info().outputPath(`invite-pending-${loc}-${width}.png`) });
    // 1280 accepts, 390 declines: both answer the same route with {accept}.
    const accept = width === 1280;
    await page.getByTestId(accept ? "room-pending-accept" : "room-pending-decline").click();
    await expect(row).toHaveCount(0);
    expect(answers).toEqual([{ accept }]);
  });
}
