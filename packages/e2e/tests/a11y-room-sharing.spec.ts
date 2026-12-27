import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { CSRF, signInAsOwner } from "./helpers";

// #209 [automapal-orcie-frontend]: the room's Share dialog, the Settings → Connections "ask to join" form and the Needs-you room
// requests, by keyboard, at 1280 and 390, in English and 简体中文. Escape in "Remove <org>?" cancels only the question (focus on Stop
// sharing) and a second Escape closes the dialog (focus on Share); each refusal is tied to its box or buttons; nothing scrolls
// sideways. If ORCIE_AXE names an axe.min.js file, each step is also checked with axe (WCAG 2.2 AA plus best practice). The peer
// routes are answered here, because the test server has no other Orcie.
test.use({ bypassCSP: true });
const AXE = process.env.ORCIE_AXE && existsSync(process.env.ORCIE_AXE) ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
async function axeClean(page: Page, label: string) {
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
    // The sidebar's Needs button (label-content-name-mismatch in English) is fixed by #919, not here.
    const r = await w.axe.run({ exclude: [['[data-testid="open-needs"]']] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  });
  expect(v, label).toEqual([]);
}
const focused = (page: Page) => page.evaluate(() => {
  const e = document.activeElement as HTMLElement | null;
  const row = e?.closest("[data-id]")?.getAttribute("data-id");
  return `${e?.dataset.testid ?? e?.tagName.toLowerCase()}${row ? "@" + row : ""}`;
});
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const PEER = { id: "peeracme01", instanceId: "0".repeat(32), name: "Acme", fingerprint: "aaaa bbbb cccc dddd eeee ffff", state: "active",
  confirmedByMe: true, confirmedByPeer: true, connected: true, via: "direct", address: "", createdAt: "2026-12-07T00:00:00Z" };
const FUTURE = () => new Date(Date.now() + 6 * 86_400_000).toISOString();

async function features(page: Page) {
  await page.route(/\/api\/session(\?|$)/, async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const res = await route.fetch(); const body = (await res.json()) as { features?: Record<string, unknown> };
    return route.fulfill({ response: res, json: { ...body, features: { ...(body.features ?? {}), invites: true, requests: true } } });
  });
  await page.route(/\/api\/peers(\?|$)/, (r) => r.fulfill({ json: { peers: [PEER], codes: [] } }));
  await page.route(/\/api\/peers\/invites(\?|$)/, (r) => r.fulfill({ json: { invites: [] } }));
  await page.route(/\/api\/peers\/listener/, (r) => r.fulfill({ json: { listener: null } }));
}

for (const [w, h] of [[1280, 800], [390, 844]] as const) for (const zh of [false, true]) {
  const at = `${w}${zh ? " zh-CN" : ""}`;
  test.describe(`#209 room sharing by keyboard, ${at}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      if (zh) await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
      await features(page);
    });

    test("Share dialog: Escape steps back once at a time; refusals are tied to what refused", async ({ page }) => {
      const session = await signInAsOwner(page.request);
      const made = await page.request.post("/api/rooms", { data: { title: "Share a11y", agentIds: [] }, headers: { [CSRF]: session.csrfToken } });
      expect(made.ok(), await made.text()).toBe(true);
      const room = (await made.json()) as { id: string };
      const calls: string[] = [];
      await page.route(`**/api/conversations/${room.id}/orcies/${PEER.id}`, (r) => { calls.push(r.request().method()); return r.fulfill({ status: 204, body: "" }); });
      await page.route(`**/api/conversations/${room.id}/orcies`, (r) => r.fulfill({ status: 400, json: { code: "bad_identifier" } }));
      await page.route(`**/api/conversations/${room.id}/remote-members/**`, (r) => r.fulfill({ status: 500, json: { code: "internal" } }));
      await page.route("**/api/conversations", async (r) => {
        const res = await r.fetch();
        const body = (await res.json()) as { conversations: { id: string }[] };
        const conversations = body.conversations.map((c) => c.id !== room.id ? c
          : { ...c, sharedWith: [{ peerId: PEER.id, org: "Acme" }], remoteMembers: [{ peerId: PEER.id, agentId: "rex", name: "Rex", org: "Acme" }] });
        await r.fulfill({ response: res, json: { ...body, conversations } });
      });
      await page.goto(`/c/${room.id}`);
      const share = page.getByTestId("room-share");
      await share.focus(); await page.keyboard.press("Enter");
      await expect(page.getByTestId("room-share-menu")).toBeVisible();
      await expect(page.getByTestId("share-org")).toHaveCount(1);
      await axeClean(page, `${at} share open`);
      expect(await overflow(page), `${at} share open`).toBeLessThanOrEqual(0);

      // Stop sharing asks first; Escape cancels the question only.
      await page.getByTestId("share-remove-org").focus(); await page.keyboard.press("Enter");
      const ask = page.getByTestId("share-remove-ask");
      await expect(ask).toBeVisible();
      await expect.poll(() => focused(page)).toBe(`share-remove-cancel@${PEER.id}`);
      await expect(ask).toHaveAccessibleDescription(/\S/);
      await axeClean(page, `${at} remove ask`);
      expect(await overflow(page), `${at} remove ask`).toBeLessThanOrEqual(0);
      await page.keyboard.press("Escape");
      await expect(ask).toHaveCount(0);
      await expect(page.getByTestId("room-share-menu")).toBeVisible();
      await expect.poll(() => focused(page)).toBe(`share-remove-org@${PEER.id}`);
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("room-share-menu")).toHaveCount(0);
      await expect.poll(() => focused(page)).toBe("room-share");
      expect(calls).toEqual([]);

      // A refused remove-agent keeps focus on its button; the invite box is not marked.
      await page.keyboard.press("Enter");
      await page.getByTestId("share-remove-agent").focus(); await page.keyboard.press("Enter");
      await expect(page.getByTestId("room-share-error")).toBeVisible();
      await expect.poll(() => focused(page)).toBe(`share-remove-agent@${PEER.id}`);
      const box = page.getByTestId("share-invite-identifier");
      await expect(box).not.toHaveAttribute("aria-invalid", "true");
      await axeClean(page, `${at} remove-agent refused`);

      // A refused invite marks the box and is read with it.
      await box.fill("not an orcie");
      await page.getByTestId("share-invite-send").focus(); await page.keyboard.press("Enter");
      await expect(box).toHaveAttribute("aria-invalid", "true");
      await expect(box).toHaveAccessibleDescription(await page.getByTestId("room-share-error").innerText());
      await axeClean(page, `${at} invite refused`);
      expect(await overflow(page), `${at} invite refused`).toBeLessThanOrEqual(0);
    });

    test("Ask to join a room: a refusal marks the box, focus stays on Send; sent puts focus back on the box", async ({ page }) => {
      await signInAsOwner(page.request);
      let refuse = true;
      await page.route(/\/api\/peers\/rooms\/pending/, (r) => r.fulfill({ json: { pending: [] } }));
      await page.route("**/api/peers/rooms/apply", (r) => refuse ? r.fulfill({ status: 400, json: { code: "bad_identifier" } }) : r.fulfill({ json: { ok: true } }));
      await page.goto("/settings/connections");
      const form = page.getByTestId("room-apply-form");
      await expect(form).toBeVisible();
      await axeClean(page, `${at} apply`);
      const id = page.getByTestId("room-apply-identifier"), roomBox = page.getByTestId("room-apply-room");
      await id.fill("nope"); await roomBox.fill("r_1");
      await page.getByTestId("room-apply-send").focus(); await page.keyboard.press("Enter");
      const err = page.getByTestId("room-apply-error");
      await expect(err).toBeVisible();
      await expect(id).toHaveAttribute("aria-invalid", "true");
      await expect(id).toHaveAccessibleDescription(await err.innerText());
      await expect(roomBox).toHaveAccessibleDescription(await err.innerText());
      await expect.poll(() => focused(page)).toBe("room-apply-send");
      await axeClean(page, `${at} apply refused`);
      expect(await overflow(page), `${at} apply refused`).toBeLessThanOrEqual(0);
      refuse = false;
      await id.fill("bob.user.orcie.automapal.com"); await roomBox.fill("r_1");
      await page.getByTestId("room-apply-send").focus(); await page.keyboard.press("Enter");
      await expect(page.getByTestId("room-apply-sent")).toBeVisible();
      await expect(form.getByRole("status")).toContainText(await page.getByTestId("room-apply-sent").innerText());
      await expect.poll(() => focused(page)).toBe("room-apply-identifier");
      await expect(id).not.toHaveAttribute("aria-invalid", "true");
      await axeClean(page, `${at} apply sent`);
    });

    test("Needs you room requests: a refusal is read with that row's buttons only; an answer moves focus to the next row", async ({ page }) => {
      await signInAsOwner(page.request);
      const row = (id: number) => ({ id, kind: "apply", identifier: `org${id}.user.orcie.automapal.com`, org: null, fingerprint: null, roomId: "r_1", title: "Plans", createdAt: "2026-12-20T12:00:00.000Z", expiresAt: FUTURE() });
      let waiting = [row(1), row(2)];
      let refuse = true;
      await page.route("**/api/peers/rooms/pending", (r) => r.request().method() === "GET" ? r.fulfill({ json: { pending: waiting } }) : r.fallback());
      await page.route("**/api/peers/rooms/pending/*/answer", (r) => {
        if (refuse) return r.fulfill({ status: 500, json: { code: "internal" } });
        const id = Number(new URL(r.request().url()).pathname.split("/").at(-2));
        waiting = waiting.filter((x) => x.id !== id);
        return r.fulfill({ json: { ok: true } });
      });
      await page.goto("/needs");
      const rows = page.getByTestId("room-pending-row");
      await expect(rows).toHaveCount(2);
      await axeClean(page, `${at} pending`);
      expect(await overflow(page), `${at} pending`).toBeLessThanOrEqual(0);
      const first = page.locator('[data-testid="room-pending-row"][data-id="1"]'), second = page.locator('[data-testid="room-pending-row"][data-id="2"]');
      await first.getByTestId("room-pending-decline").focus(); await page.keyboard.press("Enter");
      const err = page.getByTestId("room-pending-error");
      await expect(err).toBeVisible();
      for (const b of ["room-pending-accept", "room-pending-decline"]) {
        await expect(first.getByTestId(b)).toHaveAccessibleDescription(await err.innerText());
        await expect(second.getByTestId(b)).toHaveAccessibleDescription("");
      }
      await expect.poll(() => focused(page)).toBe("room-pending-decline@1");
      await axeClean(page, `${at} pending refused`);
      refuse = false;
      await page.keyboard.press("Enter");
      await expect(rows).toHaveCount(1);
      await expect.poll(() => focused(page)).toBe("room-pending-accept@2");
      await axeClean(page, `${at} pending answered`);
      expect(await overflow(page), `${at} pending answered`).toBeLessThanOrEqual(0);
    });
  });
}
