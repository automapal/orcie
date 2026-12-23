import { expect, test, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #198 C4 invite-pending (web): an unsolicited room.invite waits on the guest as a kind=invite Needs-you item. The real server
// branch (be/198-invite-pending) is not on main yet, so GET /api/peers/rooms/pending and its answer route are answered here;
// the card, copy, accept/decline bodies and en/zh-CN at 1280/390 are the page's own. [automapal-orcie-fe-4]
const FUTURE = () => new Date(Date.now() + 6 * 86_400_000 + 3_600_000).toISOString();
const INVITE = Object.freeze({ id: 7, kind: "invite", identifier: "bob.user.orcie.automapal.com", org: "Bob Co", roomId: "r_invited",
  title: "Plans", fingerprint: "AB12 CD34 EF56 7890", orgs: ["Bob Co", "Gamma Ltd"], paired: false, createdAt: "2026-12-20T12:00:00.000Z" });

/** Answers the pending list with one invite; the answer route records its body and clears the row. */
async function stubInvite(page: Page): Promise<Array<Record<string, unknown>>> {
  let waiting: Array<Record<string, unknown>> = [{ ...INVITE, expiresAt: FUTURE() }];
  const bodies: Array<Record<string, unknown>> = [];
  // The shared e2e server runs without a cloud/pairing store, so GET /api/session says features.invites: false; the guest does have
  // pairing on (be/198-invite-pending), which is what puts the pending room requests card on Needs you.
  await page.route(/\/api\/session(\?.*)?$/, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const res = await route.fetch();
    const body = await res.json() as { features?: Record<string, unknown> };
    await route.fulfill({ response: res, json: { ...body, features: { ...(body.features ?? {}), requests: true, invites: true } } });
  });
  await page.route("**/api/peers/rooms/pending", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    await route.fulfill({ json: { pending: waiting } });
  });
  await page.route("**/api/peers/rooms/pending/*/answer", async (route) => {
    expect(route.request().method()).toBe("POST");
    bodies.push((await route.request().postDataJSON()) as Record<string, unknown>);
    waiting = [];
    await route.fulfill({ json: { ok: true } });
  });
  return bodies;
}

for (const locale of ["en", "zh-CN"] as const) {
  for (const width of [1280, 390] as const) {
    // #280: en 1280 is covered by apps/web/test/p198-invite-pending.test.tsx "reads kind=invite fields…",
    // "shows the invite, consent, fingerprint and expiry, then accepts…" and "declines with {accept:false}…"; zh-CN 390 still accepts.
    if (locale === "en" && width === 1280) continue;
    const accept = locale === "en" ? width === 1280 : width === 390;
    test(`kind=invite Needs-you card, ${locale} ${width}, ${accept ? "accept" : "decline"}`, async ({ page }) => {
      await signInAsOwner(page.request);
      await page.setViewportSize({ width, height: width === 1280 ? 800 : 844 });
      if (locale === "zh-CN") await page.addInitScript(() => localStorage.setItem("orcie.locale", "zh-CN"));
      const bodies = await stubInvite(page);
      await page.goto("/needs");
      const row = page.getByTestId("room-pending-row");
      await expect(row).toBeVisible();
      await expect(row).toHaveAttribute("data-kind", "invite");
      const zh = locale === "zh-CN";
      await expect(row).toContainText(zh ? "Bob Co (bob.user.orcie.automapal.com) 邀请你加入房间“Plans”" : "Bob Co (bob.user.orcie.automapal.com) invites you to the room “Plans”.");
      await expect(page.getByTestId("room-pending-consent")).toHaveText(zh ? "Bob Co, Gamma Ltd 的成员及其 Orcie 从现在起将看到此房间中的每条消息。该名单由房主发送，我们无法核实。" : "People at Bob Co, Gamma Ltd and their Orcies will see every message in this room from now on. The host sent this list; we can’t verify it.");
      await expect(page.getByTestId("room-pending-pairs")).toHaveText(zh ? "这也会将你的 Orcie 与 Bob Co 配对。" : "This also pairs your Orcie with Bob Co.");
      await expect(page.getByTestId("room-pending-expires")).toHaveText(zh ? "等待你的答复，6 天后过期。" : "Waiting for your answer. Expires in 6 days.");
      await expect(page.getByTestId("room-pending-fingerprint")).toContainText("AB12 CD34 EF56 7890");
      const ok = page.getByTestId("room-pending-accept");
      const no = page.getByTestId("room-pending-decline");
      await expect(ok).toHaveText(zh ? "接受" : "Accept");
      await expect(no).toHaveText(zh ? "拒绝" : "Decline");
      if (width === 390) {
        for (const b of [ok, no]) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
      await page.screenshot({ path: test.info().outputPath(`invite-${locale}-${width}.png`) });

      await (accept ? ok : no).click();
      await expect(row).toHaveCount(0);
      await expect(page.getByTestId("room-pending")).toHaveCount(0);
      expect(bodies).toEqual([{ accept }]);
    });
  }
}
