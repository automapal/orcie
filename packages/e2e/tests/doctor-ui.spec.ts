import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// Item 4 on the page (web side; the server's GET /api/doctor comes from backend): Home shows only what's wrong with its fix and
// a button, Settings lists every check with Run again, at 390 and 1280. The checks are answered by a route mock here.
const CHECKS = [
  { id: "server", name: "Server", level: "ok", detail: "running" },
  { id: "disk", name: "Disk", level: "ok", detail: "plenty free" },
  { id: "providers", name: "AI providers", level: "fail", detail: "no provider signed in", fix: "Sign in to Claude, or run `orcie provider signin claude`.", action: "providers" },
  { id: "images", name: "Images", level: "warn", detail: "the agent image is older than this Orcie", fix: "Run `orcie update`." },
];

for (const w of [390, 1280]) {
  test(`Doctor on Home and in Settings at ${w}`, async ({ page }) => {
    await signInAsOwner(page.request);
    let fixed = false; let calls = 0;
    await page.route("**/api/doctor", (r) => { calls++; return r.fulfill({ json: { checks: fixed ? CHECKS.map((c) => ({ ...c, level: "ok" })) : CHECKS } }); });
    await page.setViewportSize({ width: w, height: w === 390 ? 844 : 800 });
    await page.goto("/");
    // Phone: Home is the sidebar; the checklist, and the health check above it, open from "Get started".
    if (w === 390) await page.getByTestId("gs-phone").click();
    const home = page.getByTestId("doctor-home");
    await expect(home).toBeVisible();
    await expect(page.getByTestId("doctor-home-title")).toHaveText("Something needs fixing before your agents can work");
    await expect(home.getByTestId("doctor-check")).toHaveCount(2);
    await expect(home.getByTestId("doctor-check").first()).toHaveAttribute("data-id", "providers");
    await expect(home.getByTestId("doctor-fix").first()).toHaveText("Fix: Sign in to Claude, or run orcie provider signin claude.");
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    await page.screenshot({ path: test.info().outputPath(`doctor-home-${w}.png`) });
    await home.getByTestId("doctor-action").click();
    await expect(page.getByTestId("settings-page")).toBeVisible();
    await expect(page.getByTestId("providers-section")).toBeInViewport();
    await expect(page).toHaveURL(/\/settings\/providers$/);
    // D122: the health check sits in Settings → System.
    await page.goto("/settings/system");
    const sec = page.getByTestId("doctor-section");
    await expect(sec.getByTestId("doctor-problems").getByTestId("doctor-check")).toHaveCount(2);
    await expect(sec.getByTestId("doctor-summary")).toHaveText("2 other checks passed.");
    if (w === 390) {
      // Every fix button sits under its text on a phone (commander's nit on b1f1b950).
      for (const row of await sec.getByTestId("doctor-problems").getByTestId("doctor-check").all()) {
        const b = row.getByTestId("doctor-action"); if (!(await b.count())) continue;
        const [tb, bb] = [await row.getByTestId("doctor-detail").boundingBox(), await b.boundingBox()];
        expect(bb!.y).toBeGreaterThan(tb!.y);
      }
    }
    await sec.getByText("Show passed checks").click();
    await expect(sec.getByTestId("doctor-passed").getByTestId("doctor-check")).toHaveCount(2);
    await sec.scrollIntoViewIfNeeded();
    await sec.screenshot({ path: test.info().outputPath(`doctor-settings-${w}.png`) });
    fixed = true; const before = calls;
    await sec.getByTestId("doctor-run").click();
    await expect(sec.getByTestId("doctor-summary")).toHaveText("All 4 checks passed.");
    expect(calls).toBeGreaterThan(before);
    await expect(sec.getByTestId("doctor-problems")).toHaveCount(0);
  });
}

// The real route (backend's GET /api/doctor, contract DoctorCheck): Settings shows every check the server answers, keyed by its
// stable id, and no data-folder path or port in any of the words.
test("Doctor in Settings from the real /api/doctor", async ({ page }) => {
  await signInAsOwner(page.request);
  const res = await page.request.get("/api/doctor");
  expect(res.status()).toBe(200);
  const { checks } = await res.json() as { checks: { id: string; level: string; detail: string; fix?: string }[] };
  expect(checks.length).toBeGreaterThan(0);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/settings/system");
  const sec = page.getByTestId("doctor-section");
  await expect(sec.getByTestId("doctor-run")).toBeEnabled();
  if (checks.some((c) => c.level === "ok")) await sec.getByText("Show passed checks").click();
  const ids = await sec.getByTestId("doctor-check").evaluateAll((els) => els.map((e) => e.getAttribute("data-id")));
  expect([...ids].sort()).toEqual(checks.map((c) => c.id).sort());
  for (const c of checks) {
    const row = sec.locator(`[data-testid=doctor-check][data-id="${c.id}"]`);
    await expect(row).toHaveAttribute("data-level", c.level);
    for (const t of [c.detail, c.fix ?? ""]) expect(t).not.toMatch(/\/(Users|home|data|tmp)\/|:\d{4,5}\b/);
  }
  await sec.screenshot({ path: test.info().outputPath("doctor-real-1280.png") });
});
