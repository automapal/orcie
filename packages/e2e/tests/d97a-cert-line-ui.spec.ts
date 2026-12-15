import { expect, test, type Page } from "@playwright/test";
import { ownServer } from "./own-server";

// D97(a) slice 3 web part (Author: automapal-frontend-dev): Settings → Automapal cloud, the certificate line at 1280 and 390, from a
// mocked GET /api/cloud (no test cloud orders certificates yet). Active: "Encrypted to this Orcie until <date>" with the key's start,
// and the trust line says the cloud can't read it. Busy: the plain rate-limit line, and the cloud-can-read line stays. No cert: no
// line. Nothing cut off, no sideways scroll.
const noOverflow = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const FP = "ab12cd34ef560789".padEnd(64, "0");
const base = { offered: true, registered: true, signInReady: true, instanceId: "inst_1", keyPrefix: "abcdEFGH", nameState: "active", name: "quiet-otter-42", address: "https://quiet-otter-42.user.orcie.automapal.com", tunnel: "on" };
const STATES = {
  active: { ...base, cert: { state: "active", fingerprint: FP, notAfter: "2027-03-14T12:00:00.000Z" } },
  busy: { ...base, cert: { state: "waiting", error: "rate_limited", retryAt: "2026-12-20T00:00:00.000Z" } },
  none: base,
};
const srv = ownServer("qa-d97a-cert");
test.beforeAll(async () => { await srv.setup(); });
test.afterAll(async () => { await srv.teardown(); });

for (const w of [1280, 390]) {
  test(`Settings → Automapal cloud, certificate line at ${w}`, async ({ page }) => {
    const { cookies } = await srv.owner();
    await page.context().addCookies(cookies);
    await page.setViewportSize({ width: w, height: w === 390 ? 844 : 800 });
    for (const [k, body] of Object.entries(STATES)) {
      await page.unroute("**/api/cloud");
      await page.route("**/api/cloud", (r) => (r.request().method() === "GET" ? r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) }) : r.continue()));
      await page.goto(`${srv.base()}/settings/connections`);
      const trust = page.getByTestId("cloud-trust");
      await expect(trust).toBeVisible();
      const line = page.getByTestId("cloud-cert");
      if (k === "active") {
        await expect(line).toContainText("Encrypted to this Orcie until 14 March 2027.");
        await expect(page.getByTestId("cloud-cert-key")).toHaveText("ab12 cd34 ef56 0789");
        await expect(trust).toContainText("can't read it");
      } else if (k === "busy") {
        await expect(line).toHaveText("Certificates are busy this week; this Orcie gets one by 20 December 2026.");
        await expect(trust).toContainText("could read or change");
      } else {
        await expect(page.getByTestId("cloud-address")).toBeVisible();
        await expect(line).toHaveCount(0);
        await expect(trust).toContainText("could read or change");
      }
      if (w === 390 && k !== "none") { const b = (await line.boundingBox())!; expect(b.x + b.width).toBeLessThanOrEqual(390); }
      expect(await noOverflow(page)).toBe(0);
      await page.getByTestId("cloud-address-block").screenshot({ path: test.info().outputPath(`cert-${k}-${w}.png`) });
    }
  });
}
