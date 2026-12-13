import { expect, test } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// D113 on the page (web side; the server's routes come from backend): People → Invite links makes a single-use link, shows it
// once with Copy, and lists it; the signed-out /join/<token> page offers Google's sign-in with the token, and a dead link gets
// one plain answer. At 390 and 1280. The routes are answered by route mocks here.
const TOKEN = "e2eJoinToken0123456789ab";
const url = (base: string) => `${new URL(base).origin}/join/${TOKEN}`;

for (const w of [390, 1280]) {
  test(`invite links in People at ${w}`, async ({ page, baseURL }) => {
    await signInAsOwner(page.request);
    const links: Record<string, unknown>[] = [];
    let created: unknown;
    await page.route("**/api/invite-links", async (r) => {
      if (r.request().method() === "POST") {
        created = r.request().postDataJSON();
        const row = { id: "l1", uses: 1, used: 0, expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(), letInWithoutAsking: false, role: "member", rooms: [], state: "active" };
        links.push(row);
        return r.fulfill({ status: 201, json: { ...row, url: url(baseURL!) } });
      }
      return r.fulfill({ json: { links } });
    });
    await page.setViewportSize({ width: w, height: w === 390 ? 844 : 800 });
    await page.goto("/people");
    const sec = page.getByTestId("invite-links");
    await sec.scrollIntoViewIfNeeded();
    await expect(sec.getByTestId("link-empty")).toBeVisible();
    await sec.getByTestId("link-new").click();
    await sec.getByTestId("link-create").click();
    await expect(sec.getByTestId("link-url")).toHaveValue(url(baseURL!));
    expect(created).toEqual({ uses: 1, days: 7, role: "member", canSend: true, rooms: [] });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    await sec.screenshot({ path: test.info().outputPath(`invite-link-made-${w}.png`) });
    for (const id of ["link-copy", "link-done"]) expect((await sec.getByTestId(id).boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await sec.getByTestId("link-done").click();
    await expect(sec.getByTestId("link-url")).toHaveCount(0);
    await expect(sec.getByTestId("link-row")).toHaveAttribute("data-state", "active");
    const leak = await page.evaluate((t) => document.documentElement.outerHTML.includes(t) || JSON.stringify({ ...localStorage, ...sessionStorage }).includes(t), TOKEN);
    expect(leak).toBe(false);
  });

  test(`the join page at ${w}`, async ({ page }) => {
    let alive = true;
    await page.route(`**/api/join/${TOKEN}`, (r) => (alive ? r.fulfill({ json: { orcieName: "Acme" } }) : r.fulfill({ status: 404, json: { error: "link_unknown" } })));
    await page.setViewportSize({ width: w, height: w === 390 ? 844 : 800 });
    await page.goto(`/join/${TOKEN}`);
    await expect(page.getByTestId("join-title")).toHaveText("You're invited to Acme");
    await expect(page.getByTestId("join-google")).toHaveAttribute("href", `/api/auth/google/start?join=${TOKEN}`);
    expect((await page.getByTestId("join-google").boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    await page.screenshot({ path: test.info().outputPath(`join-${w}.png`) });
    alive = false;
    await page.reload();
    await expect(page.getByTestId("join-unknown")).toBeVisible();
    await expect(page.getByTestId("join-google")).toHaveCount(0);
  });
}
