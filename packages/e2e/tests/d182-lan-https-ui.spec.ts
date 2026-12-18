import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #182 layout: the home-network HTTPS line in Settings → Connections, on route mocks of GET /api/lan and the doctor's
// `lan-https` row (e23c54eb), ok and not-linked, at 1280 and 390, light and dark. [automapal-orcie-fe-4]
const LAN = { on: true, port: 7900, addresses: ["http://192.168.1.20:7900"], names: ["orcie-box.local"], skipped: [], dropped: 0 };
// Serving: the addresses are https and `tls.name` gives the link to use, listed first.
const LAN_TLS = { ...LAN, addresses: ["https://192.168.1.20:7900"], tls: { name: "orcie-box.lan.orcie.automapal.com" } };
const ROWS = {
  ok: { id: "lan-https", code: "lan-https.ok", params: { days: 61 }, name: "Home network HTTPS", level: "ok", detail: "serving, certificate good for 61 more days" },
  not_linked: { id: "lan-https", code: "lan-https.not_linked", name: "Home network HTTPS", level: "warn", detail: "needs this server linked to the Automapal cloud; the plain http link works meanwhile", fix: "Run `sudo orcie connect` on the server." },
} as const;

for (const [w, h] of [[1280, 800], [390, 844]] as const) for (const scheme of ["light", "dark"] as const) for (const kind of ["ok", "not_linked"] as const) {
  test(`the home-network HTTPS line (${kind}) at ${w} ${scheme}`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width: w, height: h });
    await page.emulateMedia({ colorScheme: scheme });
    await page.route("**/api/session", async (route) => {
      const res = await route.fetch();
      const body = await res.json() as Record<string, unknown>;
      await route.fulfill({ response: res, json: { ...body, features: { ...(body.features as object), lan: true } } });
    });
    await page.route("**/api/lan", (route) => route.fulfill({ json: kind === "ok" ? LAN_TLS : LAN }));
    await page.route("**/api/doctor", (route) => route.fulfill({ json: { checks: [ROWS[kind]] } }));
    await page.goto("/settings/connections");
    const row = page.getByTestId("lan-section").getByTestId("lan-https");
    await expect(row).toHaveAttribute("data-level", ROWS[kind].level);
    await expect(row).toContainText(ROWS[kind].detail);
    if (kind === "ok") await expect(page.getByTestId("lan-https-link").locator("code")).toHaveText("https://orcie-box.lan.orcie.automapal.com:7900");
    else await expect(page.getByTestId("lan-https-link")).toHaveCount(0);
    if (kind === "not_linked") await expect(row.getByTestId("lan-https-fix").locator("code")).toHaveText("sudo orcie connect");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await page.getByTestId("lan-section").scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath(`d182-lan-https-${kind}-${w}-${scheme}.png`) });
  });
}
