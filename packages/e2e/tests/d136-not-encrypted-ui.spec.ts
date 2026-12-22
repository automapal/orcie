import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { ECHO_DM, signInAsOwner } from "./helpers";

// D136 layout: the not-encrypted banner sits above the app and pushes it down, nothing is hidden under it, and there is no
// sideways scroll, at 1280 and 390. The test server only listens on 127.0.0.1 (where the page shows no banner), so the banner
// is added the way the page adds it on a LAN address: the same element and body class (unit-tested in d136-not-encrypted).
// Author: automapal-frontend-dev.
const TEXT = "Not encrypted: anyone on this network can read what you see and type here.";

for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  test(`the not-encrypted banner above the app at ${w}`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width: w, height: h });
    await page.goto("/");
    await expect(page.getByTestId("not-encrypted")).toHaveCount(0); // 127.0.0.1: this machine, no banner
    await expect(page.locator(".app")).toBeVisible();
    await page.evaluate((text) => {
      const bar = document.createElement("div");
      bar.id = "not-encrypted"; bar.className = "not-encrypted"; bar.setAttribute("role", "status"); bar.setAttribute("data-testid", "not-encrypted");
      bar.textContent = text;
      document.body.insertBefore(bar, document.body.firstChild);
      document.body.classList.add("has-not-encrypted");
    }, TEXT);
    const bar = (await page.getByTestId("not-encrypted").boundingBox())!;
    const app = (await page.locator(".app").boundingBox())!;
    expect(bar.y).toBe(0);
    expect(app.y, "the app starts below the banner").toBeGreaterThanOrEqual(bar.y + bar.height - 0.5);
    expect(app.y + app.height, "and still ends at the bottom of the window").toBeLessThanOrEqual(h + 0.5);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    expect(await page.evaluate(() => document.documentElement.scrollHeight - document.documentElement.clientHeight), "no page scroll").toBeLessThanOrEqual(0);
    await page.screenshot({ path: test.info().outputPath(`d136-banner-${w}.png`) });
  });
}

// The server's word: GET /api/session with `via: "lan"` (backend-dev-2's slice 2, mocked here on top of the real answer) makes
// the page mount the banner itself, and `features.lan` shows the read-only line in Settings → Connections (GET /api/lan mocked
// in its stated shape). Full-window layers start below the banner: nothing covers it.
const LAN = { on: true, port: 7900, addresses: ["http://192.168.1.20:7900", "http://[fd12:3456::20]:7900"], names: ["orcie-box.local"],
  skipped: [{ iface: "docker0", why: "bridge" }], dropped: 3 };
async function asLan(page: Page) {
  await page.route("**/api/session", async (route) => {
    const res = await route.fetch();
    const body = await res.json() as Record<string, unknown>;
    await route.fulfill({ response: res, json: { ...body, via: "lan", features: { ...(body.features as object), lan: true } } });
  });
  await page.route("**/api/lan", (route) => route.fulfill({ json: LAN }));
}
const uncovered = (page: Page) => page.evaluate(() => {
  const r = document.getElementById("not-encrypted")!.getBoundingClientRect();
  return [0.1, 0.5, 0.9].every((f) => document.elementFromPoint(r.left + r.width * f, r.top + r.height / 2)?.closest("#not-encrypted") != null);
});

for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  test(`via lan: the page's own banner, never covered, and the home-network line at ${w}`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width: w, height: h });
    await asLan(page);
    await page.goto(`/c/${ECHO_DM}`);
    const bar = page.getByTestId("not-encrypted");
    await expect(bar).toHaveText(TEXT);
    await expect(page.getByTestId("composer-input")).toBeVisible();
    expect(await uncovered(page), "the open chat does not cover the banner").toBe(true);
    const barBox = (await bar.boundingBox())!;
    expect(await page.evaluate(() => getComputedStyle(document.body).getPropertyValue("--ne-h"))).toBe(`${Math.round(barBox.height)}px`);
    // The reply-thread panel is a full-window layer up to 900 px wide: it starts below the banner.
    const parentText = `lan thread ${Date.now()}`;
    await page.getByTestId("composer-input").fill(parentText);
    await page.getByTestId("composer-send").click();
    const parent = page.getByTestId("message").filter({ hasText: parentText }).first();
    // Under load (0.1.117's release run) the echo reply landed between the hover and the click, the list re-rendered, the
    // hover-only tools went away and the click waited out its 60 s. Let the reply land first, then hover and click as one
    // retried step.
    await expect(page.getByTestId("message").filter({ hasText: `echo: ${parentText}` }).first()).toBeVisible();
    await expect(async () => {
      await parent.hover();
      await parent.getByTestId("open-thread").click({ timeout: 3000 });
    }).toPass({ timeout: 30_000 });
    const panel = page.getByTestId("thread-panel");
    await expect(panel).toBeVisible();
    expect(await uncovered(page), "the thread panel does not cover the banner").toBe(true);
    expect((await panel.boundingBox())!.y).toBeGreaterThanOrEqual(barBox.y + barBox.height - 0.5);
    await page.screenshot({ path: test.info().outputPath(`d136-lan-thread-${w}.png`) });
    // The quick switcher's backdrop too.
    await page.keyboard.press("Control+k");
    await expect(page.locator(".qs-backdrop")).toBeVisible();
    expect(await uncovered(page), "the quick switcher does not cover the banner").toBe(true);
    await page.keyboard.press("Escape");

    await page.goto("/settings/connections");
    const lan = page.getByTestId("lan-section");
    await expect(lan.getByTestId("lan-addresses")).toHaveText(/192\.168\.1\.20:7900[\s\S]*fd12:3456::20/);
    await expect(lan.getByTestId("lan-names")).toContainText("orcie-box.local");
    await expect(lan.getByTestId("lan-skipped")).toContainText("docker0 (bridge)");
    await expect(lan.getByTestId("lan-dropped")).toContainText("3 requests");
    await expect(lan.locator("a, button, input")).toHaveCount(0);
    expect(await uncovered(page)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await lan.scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath(`d136-lan-settings-${w}.png`) });
  });
}

// QA (via first): a plain-http address the server knows is not the LAN listener (a Tailscale address, D107: encrypted by the
// tunnel) loses the URL check's banner once GET /api/session says `via: "public"`. The banner is put in before the app runs,
// as the URL check would on such an address.
test("via public takes the URL check's banner away", async ({ page }) => {
  await signInAsOwner(page.request);
  await page.addInitScript((text) => {
    document.addEventListener("DOMContentLoaded", () => {
      const bar = document.createElement("div");
      bar.id = "not-encrypted"; bar.className = "not-encrypted"; bar.setAttribute("data-testid", "not-encrypted"); bar.textContent = text;
      document.body.insertBefore(bar, document.body.firstChild);
      document.body.classList.add("has-not-encrypted");
    });
  }, TEXT);
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  await page.route("**/api/session", async (route) => {
    await held;
    const res = await route.fetch();
    await route.fulfill({ response: res, json: { ...(await res.json() as object), via: "public" } });
  });
  await page.goto("/");
  await expect(page.getByTestId("not-encrypted")).toBeVisible(); // before the session answers
  release();
  await expect(page.getByTestId("not-encrypted")).toHaveCount(0);
  await expect(page.locator(".app")).toBeVisible();
  expect(await page.evaluate(() => document.body.classList.contains("has-not-encrypted"))).toBe(false);
});

// Owner bug on the home server (commander): over the LAN listener, Settings → Connections offered "Sign in … to link this
// Orcie", and the click said only "That didn't work". #2779 [automapal-orcie-fe-2]: there it now links by the server's
// device-code flow (/api/cloud/lan-link): name, short code at the cloud, then Finish here with a fresh two-step code. GET
// /api/cloud and the lan-link routes are mocked (the test server has no cloud); /api/cloud/register is never called.
for (const [w, h] of [[1280, 800], [390, 844]] as const) {
  test(`via lan: link by short code, then finish with a two-step code, at ${w}`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width: w, height: h });
    await asLan(page);
    let linked = false;
    let state: Record<string, unknown> = { state: "none" };
    await page.route("**/api/cloud", (route) => route.request().method() === "GET"
      ? route.fulfill({ json: linked ? { offered: true, registered: true, signInReady: true, instanceId: "inst_1" } : { offered: true, registered: false, signInReady: false } })
      : route.fallback());
    let registered = 0;
    await page.route("**/api/cloud/register", (route) => { registered++; return route.fulfill({ status: 403, json: { error: "lan_owner_power" } }); });
    let started: unknown;
    let confirmed: unknown;
    await page.route("**/api/cloud/lan-link**", async (route) => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      if (path.endsWith("/start")) {
        started = req.postDataJSON();
        state = { state: "waiting", userCode: "WDJB-MJHT", linkUrl: "https://orcie.automapal.com/link" };
        return route.fulfill({ json: { userCode: "WDJB-MJHT", linkUrl: "https://orcie.automapal.com/link", keyPrefix: "abcdEFGH", expiresIn: 600 } });
      }
      if (path.endsWith("/confirm")) { confirmed = req.postDataJSON(); linked = true; state = { state: "done" }; return route.fulfill({ json: { state: "done", name: "ann-mac" } }); }
      if (path.endsWith("/cancel")) { state = { state: "none" }; return route.fulfill({ json: { ok: true } }); }
      return route.fulfill({ json: state });
    });
    await page.goto("/settings/connections");
    const go = page.getByTestId("cloud-connect");
    await expect(go).toHaveText("Sign in to link this Orcie");
    await expect(page.getByTestId("cloud-connect-lan")).toContainText("linking uses a short code");
    await page.getByTestId("cloud-lan-name").fill("ann-mac");
    await expect(go).toBeEnabled();
    await go.click();
    await expect(page.getByTestId("cloud-user-code")).toHaveText("WDJB-MJHT");
    await expect(page.getByTestId("cloud-link-url")).toHaveAttribute("href", "https://orcie.automapal.com/link");
    expect(started).toEqual({ name: "ann-mac" });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: test.info().outputPath(`d136-cloud-lan-${w}.png`), fullPage: true });
    // The owner types the code at the cloud and approves; the page follows the server to the confirm step.
    state = { state: "confirm", email: "ann@example.com", name: "ann-mac", codeNeeded: true, twoStep: true };
    await expect(page.getByTestId("cloud-lan-confirm")).toContainText("ann@example.com");
    const yes = page.getByTestId("cloud-lan-confirm-yes");
    await expect(yes).toBeDisabled();
    await page.getByTestId("cloud-lan-code").fill("123456");
    await yes.click();
    await expect(page.getByTestId("cloud-lan-confirm")).toHaveCount(0);
    await expect(page.getByTestId("cloud-connect")).toHaveCount(0);
    expect(confirmed).toEqual({ code: "123456" });
    expect(registered).toBe(0);
    await page.screenshot({ path: test.info().outputPath(`d136-cloud-lan-done-${w}.png`), fullPage: true });
  });
}
