import { expect, test } from "@playwright/test";
import { CSRF, signInAsOwner } from "./helpers";

// #198 C4 r2 (web): inviting an UNPAIRED Orcie by identifier in the room's share panel. be-4's server starts the D98
// pairing and answers 202 {status:"pairing", identifier}; room.invite goes out once the pairing is active. The route is
// stubbed here so this checks the page's own wording, state, en/zh-CN and 1280/390 before that branch merges.
// [automapal-orcie-fe-4]
const ID = "bob.user.orcie.automapal.com";
const SINCE = "2026-12-21T12:00:00.000Z";

for (const locale of ["en", "zh-CN"] as const) {
  for (const width of [1280, 390] as const) {
    test(`invite an unpaired Orcie: pairing requested, ${locale} ${width}`, async ({ page }) => {
      const session = await signInAsOwner(page.request);
      await page.setViewportSize({ width, height: width === 1280 ? 800 : 844 });
      if (locale === "zh-CN") await page.addInitScript(() => localStorage.setItem("orcie.locale", "zh-CN"));
      const made = await page.request.post("/api/rooms", { data: { title: "Pairing room", agentIds: [] }, headers: { [CSRF]: session.csrfToken } });
      expect(made.ok(), await made.text()).toBe(true);
      const room = (await made.json()) as { id: string };
      const bodies: Array<Record<string, unknown>> = [];
      await page.route(/\/api\/peers(\?.*)?$/, async (route) => {
        if (route.request().method() === "GET") await route.fulfill({ json: { peers: [], codes: [] } });
        else await route.fallback();
      });
      await page.route(`**/api/conversations/${room.id}/orcies`, async (route) => {
        expect(route.request().method()).toBe("POST");
        bodies.push((await route.request().postDataJSON()) as Record<string, unknown>);
        await route.fulfill({ status: 202, json: { status: "pairing", identifier: ID } });
      });
      await page.goto(`/c/${room.id}`);
      await page.getByTestId("room-share").click();
      const input = page.getByTestId("share-invite-identifier");
      await input.fill(ID);
      await page.getByTestId("share-invite-send").click();
      const sent = page.getByTestId("share-invite-sent");
      await expect(sent).toBeVisible();
      await expect(sent).toHaveAttribute("data-state", "pairing");
      await expect(sent).toHaveText(locale === "zh-CN"
        ? `已请求与 ${ID} 配对。对方接受后会发送邀请。`
        : `Pairing requested with ${ID}. Invite sent when they accept.`);
      await expect(input).toHaveValue("");
      await expect(page.getByTestId("room-share-error")).toHaveCount(0);
      expect(bodies).toEqual([{ identifier: ID }]);
      if (width === 390) {
        for (const el of [input, page.getByTestId("share-invite-send")]) expect((await el.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        const panel = (await page.getByTestId("room-share-menu").boundingBox())!;
        expect(panel.x).toBeGreaterThanOrEqual(0);
        expect(panel.x + panel.width).toBeLessThanOrEqual(390);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
      await page.screenshot({ path: test.info().outputPath(`invite-unpaired-${locale}-${width}.png`) });
    });
  }
}

// Waiting unpaired invites come back in the host room view as `invitesPending` (shape agreed with be-4) so a reopened
// panel still lists them until the pairing accepts, the invite is refused, or seven days pass.
for (const locale of ["en", "zh-CN"] as const) {
  for (const width of [1280, 390] as const) {
    test(`waiting unpaired invite in the room view, ${locale} ${width}`, async ({ page }) => {
      const session = await signInAsOwner(page.request);
      await page.setViewportSize({ width, height: width === 1280 ? 800 : 844 });
      if (locale === "zh-CN") await page.addInitScript(() => localStorage.setItem("orcie.locale", "zh-CN"));
      const made = await page.request.post("/api/rooms", { data: { title: "Pending invite room", agentIds: [] }, headers: { [CSRF]: session.csrfToken } });
      expect(made.ok(), await made.text()).toBe(true);
      const room = (await made.json()) as { id: string };
      await page.route(/\/api\/peers(\?.*)?$/, async (route) => {
        if (route.request().method() === "GET") await route.fulfill({ json: { peers: [], codes: [] } });
        else await route.fallback();
      });
      await page.route(/\/api\/conversations(\?.*)?$/, async (route) => {
        if (route.request().method() !== "GET") return route.fallback();
        const res = await route.fetch();
        const body = await res.json() as { conversations?: Array<Record<string, unknown>> };
        await route.fulfill({ response: res, json: { ...body, conversations: (body.conversations ?? []).map((c) => c.id === room.id ? { ...c, invitesPending: [{ identifier: ID, name: "bob", since: SINCE }] } : c) } });
      });
      await page.goto(`/c/${room.id}`);
      await page.getByTestId("room-share").click();
      const row = page.getByTestId("share-invite-pending");
      await expect(row).toHaveCount(1);
      await expect(row).toHaveText(locale === "zh-CN" ? `已请求与 ${ID} 配对。对方接受后会发送邀请。` : `Pairing requested with ${ID}. Invite sent when they accept.`);
      await expect(row).toHaveAttribute("data-identifier", ID);
      await expect(row).toHaveAttribute("data-since", SINCE);
      await expect(page.getByTestId("share-none")).toHaveCount(0);
      if (width === 390) {
        for (const el of [page.getByTestId("share-invite-identifier"), page.getByTestId("share-invite-send")]) expect((await el.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        const panel = (await page.getByTestId("room-share-menu").boundingBox())!;
        expect(panel.x).toBeGreaterThanOrEqual(0);
        expect(panel.x + panel.width).toBeLessThanOrEqual(390);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
      await page.screenshot({ path: test.info().outputPath(`invite-pending-view-${locale}-${width}.png`) });
    });
  }
}
