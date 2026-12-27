import { expect, test, type Page } from "@playwright/test";
import { CSRF, raw, serviceToken, signInAsOwner } from "./helpers";

// #198 C4 r2 a11y: the waiting unpaired invites in the RoomSharing panel (share-invite-pending rows). An axe-core run
// (WCAG 2.0/2.1/2.2 A/AA + best-practice) over the open share dialog found 0 violations in en and zh-CN at 320, 390
// and 1280, light and dark, with a 32-character Orcie name. These specs lock in the keyboard path and 320 px reflow.
// [automapal-orcie-fe-4]

const letters = (n = 6) => Array.from({ length: n }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");
const suffix = ".user.orcie.automapal.com";

// Every invite to an unpaired Orcie counts against the workspace's daily send cap (ROOM_LIMITS.pendingTotal, 50 in 24 h),
// and other specs send invites too, so a repeated or full run filled it and seedPending got 429 pending_full. Each test
// starts a fresh 24 h window on the server's test clock instead of depending on what ran before. [automapal-orcie-be-2]
test.beforeEach(async () => {
  const r = await raw("POST", "/api/test/clock", { authorization: `Bearer ${serviceToken()}` }, JSON.stringify({ advanceMs: 24 * 60 * 60_000 + 60_000 }));
  expect(r.status).toBe(200);
});

async function seedPending(page: Page): Promise<{ room: string; ids: [string, string] }> {
  const session = await signInAsOwner(page.request);
  const made = await page.request.post("/api/rooms", { data: { title: `Pending a11y ${letters()}`, agentIds: [] }, headers: { [CSRF]: session.csrfToken } });
  expect(made.ok(), await made.text()).toBe(true);
  const room = ((await made.json()) as { id: string }).id;
  // One ordinary name and the longest Orcie name the contract accepts (NAME_MAX 32), so the row has to wrap.
  const ids: [string, string] = [`p${letters()}${suffix}`, `${letters(4)}${"x".repeat(28)}${suffix}`];
  for (const identifier of ids) {
    const r = await page.request.post(`/api/conversations/${room}/orcies`, { data: { identifier }, headers: { [CSRF]: session.csrfToken } });
    expect(r.status(), await r.text()).toBe(202);
    expect(await r.json()).toEqual({ status: "pairing", identifier });
  }
  return { room, ids };
}

async function openPanel(page: Page, room: string): Promise<void> {
  await page.goto(`/c/${room}`);
  await expect(page.getByTestId("room-share")).toBeVisible();
  await page.getByTestId("room-share").click();
  await expect(page.getByTestId("room-share-menu")).toBeVisible();
  await expect(page.getByTestId("share-invite-pending")).toHaveCount(2);
}

async function focused(page: Page): Promise<string> {
  return page.evaluate(() => {
    const e = document.activeElement as HTMLElement | null;
    return e?.getAttribute("data-testid") ?? e?.tagName.toLowerCase() ?? "(none)";
  });
}

/** Presses Tab until the control with this test id has focus. The budget is the page's own count of focusable controls: the
 *  sidebar lists every room, and rooms made earlier in the run (this spec's and others', there is no room delete) pushed Share
 *  past a fixed 120 stops. [automapal-orcie-be-2] */
async function tabTo(page: Page, testId: string): Promise<void> {
  const max = await page.evaluate(() => document.querySelectorAll('a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])').length + 10);
  const path: string[] = [];
  for (let i = 0; i < max; i++) {
    await page.keyboard.press("Tab");
    const at = await focused(page);
    if (at === testId) return;
    path.push(at);
  }
  throw new Error(`${testId} can't be reached with Tab; focus went: ${path.join(" → ")}`);
}

/** Any element whose box sticks out past the 320 px viewport (a box that scrolls or clips its content is allowed). */
async function sideways(page: Page): Promise<{ pageWidth: number; vw: number; out: string[] }> {
  return page.evaluate(() => {
    const vw = window.innerWidth;
    const label = (el: Element) => `${el.tagName.toLowerCase()}${el.getAttribute("data-testid") ? `[${el.getAttribute("data-testid")}]` : ""}`;
    const out: string[] = [];
    for (const el of Array.from(document.querySelectorAll("body *"))) {
      const b = el.getBoundingClientRect();
      if (b.width <= 0 || b.height <= 0) continue;
      if (b.right <= vw + 1 && b.left >= -1) continue;
      if (getComputedStyle(el).position === "fixed") continue;
      let clipped = false;
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
        if (["auto", "scroll", "hidden", "clip"].includes(getComputedStyle(p).overflowX)) { clipped = true; break; }
      }
      if (clipped) continue;
      const p = el.parentElement;
      if (p && p !== document.body) { const pb = p.getBoundingClientRect(); if (pb.right > vw + 1 || pb.left < -1) continue; }
      out.push(`${label(el)} spans ${Math.round(b.left)}..${Math.round(b.right)}`);
    }
    return { pageWidth: document.documentElement.scrollWidth, vw, out };
  });
}

for (const locale of ["en", "zh-CN"] as const) {
  test(`pending invite rows reflow at 320 px (${locale})`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 800 });
    if (locale === "zh-CN") await page.addInitScript(() => localStorage.setItem("orcie.locale", "zh-CN"));
    const { room, ids } = await seedPending(page);
    await openPanel(page, room);
    const rows = page.getByTestId("share-invite-pending");
    for (const id of ids) await expect(rows.filter({ hasText: id })).toBeVisible();
    const layout = await page.evaluate(() => {
      const panel = document.querySelector('[data-testid="room-share-menu"]')!.getBoundingClientRect();
      const rows = [...document.querySelectorAll('[data-testid="share-invite-pending"]')].map((el) => {
        const b = el.getBoundingClientRect();
        return { left: b.left, right: b.right, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth };
      });
      return { panel: { left: panel.left, right: panel.right, width: panel.width }, rows };
    });
    expect(layout.panel.left).toBeGreaterThanOrEqual(0);
    expect(layout.panel.right).toBeLessThanOrEqual(320);
    expect(layout.panel.width).toBeLessThanOrEqual(320);
    for (const r of layout.rows) {
      expect(r.left).toBeGreaterThanOrEqual(0);
      expect(r.right).toBeLessThanOrEqual(320);
      expect(r.scrollWidth, "the pending row wraps instead of scrolling sideways").toBeLessThanOrEqual(r.clientWidth + 1);
    }
    const side = await sideways(page);
    expect(side.pageWidth, `the page is ${side.pageWidth} px wide in a ${side.vw} px viewport`).toBeLessThanOrEqual(side.vw + 1);
    expect(side.out, "content past the viewport edge").toEqual([]);
    for (const id of ["share-invite-identifier", "share-invite-send"]) expect((await page.getByTestId(id).boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await page.screenshot({ path: test.info().outputPath(`pending-rows-320-${locale}.png`) });
  });
}

for (const width of [320, 1280] as const) {
  test(`pending invite rows by keyboard only at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    const { room, ids } = await seedPending(page);
    await page.goto(`/c/${room}`);
    await expect(page.getByTestId("room-share")).toBeEnabled();
    // No clicks and no .focus(): Tab reaches Share, Enter opens the dialog.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await tabTo(page, "room-share");
    expect(await page.getByTestId("room-share").evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe("none");
    await page.keyboard.press("Enter");
    const menu = page.getByTestId("room-share-menu");
    await expect(menu).toBeVisible();
    // Focus is checked with toBeFocused, which waits: one read right after a key raced the re-render under load
    // [automapal-orcie-be-3].
    await expect(page.getByTestId("room-share")).toBeFocused();
    await expect(menu.getByRole("listitem")).toHaveCount(2);
    for (const id of ids) await expect(menu.getByRole("listitem").filter({ hasText: id })).toBeVisible();
    // The static pending rows are skipped in the Tab order; the next stop is the identifier field.
    await page.keyboard.press("Tab");
    await expect(page.getByTestId("share-invite-identifier")).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(page.getByTestId("room-share")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByTestId("share-invite-identifier")).toBeFocused();
    await page.keyboard.type(`k${letters()}${suffix}`);
    // Send is disabled until the field has text; Tab skips it until the typed text has rendered.
    await expect(page.getByTestId("share-invite-send")).toBeEnabled();
    await page.keyboard.press("Tab");
    await expect(page.getByTestId("share-invite-send")).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(page.getByTestId("share-invite-identifier")).toBeFocused();
    // Escape closes the dialog and puts focus back on Share.
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(page.getByTestId("room-share")).toBeFocused();
    // Space opens it again, and Escape returns focus again.
    await page.keyboard.press("Space");
    await expect(menu).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);
    await expect(page.getByTestId("room-share")).toBeFocused();
  });
}
