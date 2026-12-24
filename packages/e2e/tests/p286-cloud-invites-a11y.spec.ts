import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #286 Settings → Cloud, People → Invites / Invite links, Needs you → access requests, in en and zh-CN at 390 and 1280. After each
// step, focus must be on a real control and never on the page. Nothing may stick out sideways. The routes are answered by route mocks.
// With ORCIE_AXE_JS pointing at axe.min.js (axe-core 4.x), every view also gets an axe run (wcag2a/aa, wcag21a/aa, wcag22aa,
// best-practice) that must find 0 violations. The repo has no axe dependency, so without it the specs skip that check.
// [automapal-orcie-fe-2]
const AXE = process.env.ORCIE_AXE_JS;
const when = (ms: number) => new Date(Date.now() + ms).toISOString();

async function axe(page: Page, where: string): Promise<void> {
  if (!AXE) return;
  if (!(await page.evaluate(() => "axe" in window))) await page.evaluate(readFileSync(AXE, "utf8"));
  const found = await page.evaluate(async () => {
    const r = await (window as unknown as { axe: { run: (c: unknown, o: unknown) => Promise<{ violations: { id: string; nodes: { target: unknown }[] }[] }> } })
      .axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => JSON.stringify(n.target)).join(", ")}`);
  });
  expect(found, `axe at ${where}`).toEqual([]);
}

/** The focused control's test id; the page itself counts as a failure. */
async function focus(page: Page): Promise<string> {
  return page.evaluate(() => {
    const e = document.activeElement as HTMLElement | null;
    if (!e || e === document.body) return "(body)";
    return e.getAttribute("data-testid") ?? e.tagName.toLowerCase();
  });
}
async function focusOn(page: Page, testId: string): Promise<void> {
  await expect.poll(() => focus(page)).toBe(testId);
}
async function noSideways(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}
/** A keyboard press: focus, then Enter. */
async function press(page: Page, testId: string, within = page.locator("body")): Promise<void> {
  const el = within.getByTestId(testId).first();
  await el.focus();
  await page.keyboard.press("Enter");
}

for (const locale of ["en", "zh-CN"] as const) {
  for (const [w, h] of [[390, 844], [1280, 800]] as const) {
    test.describe(`#286 ${locale} at ${w}`, () => {
      test.beforeEach(async ({ page }) => {
        await page.setViewportSize({ width: w, height: h });
        if (locale === "zh-CN") await page.addInitScript(() => localStorage.setItem("orcie.locale", "zh-CN"));
        await signInAsOwner(page.request);
      });

      test("Settings → Cloud: a refused Connect keeps focus on Connect", async ({ page }) => {
        await page.route("**/api/cloud", (r) => r.request().method() === "GET"
          ? r.fulfill({ json: { offered: true, registered: false, signInReady: false } }) : r.fallback());
        let sent = 0;
        await page.route("**/api/cloud/register", async (r) => { sent++; await new Promise((s) => setTimeout(s, 300)); return r.fulfill({ status: 503, json: { error: "cloud_unreachable", code: "cloud_unreachable" } }); });
        await page.goto("/settings/connections");
        await expect(page.getByTestId("cloud-connect")).toBeVisible();
        await axe(page, "cloud connect");
        await press(page, "cloud-connect");
        await page.keyboard.press("Enter");
        await expect(page.getByTestId("cloud-error")).toBeVisible();
        expect(sent).toBe(1);
        await focusOn(page, "cloud-connect");
        await noSideways(page);
        await axe(page, "cloud refused");
      });

      test("People → Invites and Invite links: focus follows each step", async ({ page, baseURL }) => {
        let invites: Record<string, unknown>[] = [{ id: "aa11aa11aa11aa11", email: "ann@example.test", status: "open", createdAt: when(-86_400_000), expiresAt: when(6 * 86_400_000), grants: { role: "member", rooms: [] } }];
        await page.route("**/api/invites", (r) => {
          if (r.request().method() !== "POST") return r.fulfill({ json: { invites } });
          const row = { id: "bb22bb22bb22bb22", email: "bob@example.test", status: "open", createdAt: when(0), expiresAt: when(7 * 86_400_000), grants: { role: "member", rooms: [] } };
          invites = [...invites, row];
          return r.fulfill({ status: 201, json: { ...row, joinUrl: `${new URL(baseURL!).origin}/join/e2eInviteJoin0123456789` } });
        });
        await page.route("**/api/invites/*", (r) => { invites = invites.filter((i) => !r.request().url().endsWith(String(i.id))); return r.fulfill({ json: {} }); });
        let links: Record<string, unknown>[] = [];
        await page.route("**/api/invite-links", (r) => {
          if (r.request().method() !== "POST") return r.fulfill({ json: { links } });
          const row = { id: "l1", uses: 1, used: 0, expiresAt: when(7 * 86_400_000), letInWithoutAsking: false, role: "member", rooms: [], state: "active" };
          links = [row];
          return r.fulfill({ status: 201, json: { ...row, url: `${new URL(baseURL!).origin}/join/e2eJoinToken0123456789ab` } });
        });
        await page.route("**/api/invite-links/*", (r) => { links = []; return r.fulfill({ json: {} }); });
        await page.goto("/people");
        const inv = page.getByTestId("invites");
        await expect(inv.getByTestId("invite-row")).toHaveCount(1);
        await axe(page, "people");

        await press(page, "invite-new", inv);
        await focusOn(page, "invite-email");
        await axe(page, "invite form");
        await press(page, "invite-cancel", inv);
        await focusOn(page, "invite-new");
        await press(page, "invite-new", inv);
        await page.keyboard.type("bob@example.test");
        await press(page, "invite-create", inv);
        await focusOn(page, "invite-join-copy");
        await noSideways(page);
        await axe(page, "invite made");
        await press(page, "invite-join-done", inv);
        await focusOn(page, "invite-new");

        const row = inv.getByTestId("invite-row").filter({ hasText: "ann@example.test" });
        await press(page, "invite-edit", row);
        await focusOn(page, "access-role-viewer");
        await axe(page, "invite edit");
        await press(page, "invite-edit-cancel", row);
        await focusOn(page, "invite-edit");
        await press(page, "invite-revoke", row);
        await focusOn(page, "invite-revoke-cancel");
        await noSideways(page);
        await axe(page, "invite revoke ask");
        await press(page, "invite-revoke-cancel", row);
        await focusOn(page, "invite-revoke");
        await press(page, "invite-revoke", row);
        await press(page, "invite-revoke-confirm", row);
        await expect(inv.getByTestId("invite-row")).toHaveCount(1);
        await focusOn(page, "invite-new");

        const sec = page.getByTestId("invite-links");
        await press(page, "link-new", sec);
        await focusOn(page, "link-single");
        await axe(page, "link form");
        await press(page, "link-cancel", sec);
        await focusOn(page, "link-new");
        await press(page, "link-new", sec);
        await press(page, "link-create", sec);
        await focusOn(page, "link-copy");
        await noSideways(page);
        await axe(page, "link made");
        await press(page, "link-done", sec);
        await focusOn(page, "link-new");
        await press(page, "link-revoke", sec);
        await focusOn(page, "link-revoke-cancel");
        await axe(page, "link revoke ask");
        await press(page, "link-revoke-cancel", sec);
        await focusOn(page, "link-revoke");
        await press(page, "link-revoke", sec);
        await press(page, "link-revoke-confirm", sec);
        await expect(sec.getByTestId("link-empty")).toBeVisible();
        await focusOn(page, "link-new");
      });

      test("Needs you → access requests: focus goes to the next card, then the Open tab", async ({ page }) => {
        let left = [
          { id: "p_ann", displayName: "Ann Lee", email: "ann@example.test", requestedAt: when(-3_600_000), expiresAt: when(13 * 86_400_000) },
          { id: "p_bob", displayName: "Bob", email: "bob@example.test", requestedAt: when(-60_000), expiresAt: when(14 * 86_400_000) },
        ];
        await page.route("**/api/people/requests", (r) => r.fulfill({ json: { requests: left, full: false } }));
        await page.route(/\/api\/people\/[^/]+\/(approve|deny)$/, (r) => { left = left.filter((q) => !r.request().url().includes(`/${q.id}/`)); return r.fulfill({ json: {} }); });
        await page.goto("/needs");
        await expect(page.getByTestId("access-card")).toHaveCount(2);
        await axe(page, "access requests");
        const ann = page.getByTestId("access-card").filter({ hasText: "ann@example.test" });
        await press(page, "access-approve", ann);
        await focusOn(page, "access-role-viewer");
        await axe(page, "access approve");
        await press(page, "access-cancel", ann);
        await focusOn(page, "access-approve");
        await press(page, "access-deny", ann);
        await focusOn(page, "access-cancel");
        await noSideways(page);
        await axe(page, "access deny ask");
        await press(page, "access-deny-confirm", ann);
        await expect(page.getByTestId("access-card")).toHaveCount(1);
        await focusOn(page, "access-approve");
        const bob = page.getByTestId("access-card");
        await press(page, "access-deny", bob);
        await press(page, "access-deny-confirm", bob);
        await expect(page.getByTestId("access-card")).toHaveCount(0);
        await focusOn(page, "needs-tab");
        await axe(page, "access none left");
      });
    });
  }
}
