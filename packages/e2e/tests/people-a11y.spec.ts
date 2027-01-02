import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// Board #232 a11y pass on the People page and its Invites and Invite links panels: en and zh-CN, at 390 and 1280 px.
// Every button that hides itself (Turn off, Approve, Make owner, Reset password, Sign out a session, Invite, Edit, Revoke,
// New link, Done) must hand keyboard focus to the next useful control instead of dropping it on the page. Each confirm
// strip must take focus on its Cancel button and close on Escape. The page must not scroll sideways at 390 px. When
// ORCIE_AXE points at axe.min.js, each state also gets an axe-core run (WCAG 2.0/2.1/2.2 A/AA + best-practice) that must
// find nothing. The API is mocked with state, so rows change the way the server would change them. [automapal-orcie-fe-4]

test.use({ bypassCSP: true });
const AXE = process.env.ORCIE_AXE && existsSync(process.env.ORCIE_AXE) ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";

async function check(page: Page, label: string): Promise<void> {
  const width = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(width, `${label}: the page scrolls sideways`).toBeLessThanOrEqual(0);
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const found = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
    const r = await w.axe.run({ exclude: [['[data-testid="open-needs"]']] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  });
  expect(found, `${label}: axe`).toEqual([]);
}

async function focused(page: Page): Promise<string> {
  return page.evaluate(() => {
    const e = document.activeElement as HTMLElement | null;
    return e?.getAttribute("data-testid") ?? e?.tagName.toLowerCase() ?? "(none)";
  });
}

/** Keyboard only: focus the control and press Enter, the way a Tab user would. */
async function press(target: Locator): Promise<void> {
  await target.focus();
  await target.press("Enter");
}

const when = (m: number) => new Date(Date.now() + m * 60000).toISOString();

async function mock(page: Page): Promise<void> {
  const people = [
    { id: "owner", displayName: "Olivia Owner", email: "owner@example.test", state: "approved", role: "owner", lastSeenAt: when(-1) },
    { id: "p_ann", displayName: "Ann Lee with a longer display name", email: "ann.lee.with.a.long.address@example.test", state: "approved", role: "member", canSend: true, grants: { rooms: [], agents: [] }, lastSeenAt: when(-60) },
    { id: "p_bob", displayName: "Bob", email: "bob@example.test", state: "pending", role: "member", lastSeenAt: when(-5) },
  ];
  await page.route(/\/api\/people(\?|$)/, (r) => r.fulfill({ json: { people } }));
  await page.route(/\/api\/people\/[^/]+$/, (r) => {
    const p = people.find((x) => r.request().url().endsWith(`/${x.id}`))!;
    const body = r.request().postDataJSON() as { state?: string } | null;
    if (body?.state) p.state = body.state;
    return r.fulfill({ json: p });
  });
  // D3667 §4 (Q195) [automapal-orcie-fe-4]: Make owner / Make member replaces Edit access.
  await page.route(/\/api\/people\/[^/]+\/role$/, (r) => {
    const p = people.find((x) => r.request().url().endsWith(`/${x.id}/role`));
    const body = r.request().postDataJSON() as { role?: string } | null;
    if (p && body?.role) p.role = body.role;
    return r.fulfill({ json: {} });
  });
  await page.route(/\/api\/members\/[^/]+\/password-reset$/, (r) => r.fulfill({ json: { url: `${new URL(r.request().url()).origin}/reset/abcdefabcdefabcdefabcdef` } }));
  const sessions = [
    { id: "sess_aaaaaaaaaaaaaaaa", personId: "owner", createdAt: when(-600), lastUsedAt: when(-1), current: true, secondFactorPassed: true },
    { id: "sess_bbbbbbbbbbbbbbbb", personId: "p_ann", createdAt: when(-900), lastUsedAt: when(-60), current: false, secondFactorPassed: false },
  ];
  await page.route(/\/api\/sessions(\?|$)/, (r) => r.fulfill({ json: { sessions } }));
  await page.route(/\/api\/sessions\/[^/]+\/revoke$/, (r) => {
    const i = sessions.findIndex((s) => r.request().url().includes(`/${s.id}/`));
    if (i >= 0) sessions.splice(i, 1);
    return r.fulfill({ json: {} });
  });
  const invites: Record<string, unknown>[] = [
    { id: "aa11aa11aa11aa11", email: "a-very-long-address-for-a-person@example.test", status: "open", createdAt: when(-1440), expiresAt: when(13 * 1440), grants: { role: "member", canSend: true, rooms: [], agents: [] } },
    { id: "bb22bb22bb22bb22", email: "used@example.test", status: "used", createdAt: when(-5 * 1440), expiresAt: when(9 * 1440) },
  ];
  await page.route(/\/api\/invites(\?|$)/, (r) => {
    if (r.request().method() !== "POST") return r.fulfill({ json: { invites } });
    const made = { id: "cc33cc33cc33cc33", email: "new@example.test", status: "open", createdAt: when(0), expiresAt: when(14 * 1440), grants: { role: "member", canSend: true, rooms: [], agents: [] } };
    invites.unshift(made);
    return r.fulfill({ status: 201, json: { ...made, joinUrl: `${new URL(r.request().url()).origin}/join/invitetokeninvitetoken` } });
  });
  await page.route(/\/api\/invites\/[^/]+$/, (r) => {
    const i = invites.findIndex((x) => r.request().url().endsWith(`/${String(x["id"])}`));
    if (r.request().method() === "DELETE") { if (i >= 0) invites.splice(i, 1); return r.fulfill({ status: 204 }); }
    return r.fulfill({ json: invites[i] });
  });
  const links: Record<string, unknown>[] = [{ id: "l1", uses: 5, used: 1, expiresAt: when(7 * 1440), letInWithoutAsking: false, role: "member", rooms: [], state: "active" }];
  await page.route(/\/api\/invite-links(\?|$)/, (r) => {
    if (r.request().method() !== "POST") return r.fulfill({ json: { links } });
    const made = { ...links[0], id: "l2", uses: 1, used: 0 };
    links.unshift(made);
    return r.fulfill({ status: 201, json: { ...made, url: `${new URL(r.request().url()).origin}/join/linktokenlinktokenlink` } });
  });
  await page.route(/\/api\/invite-links\/[^/]+$/, (r) => {
    const i = links.findIndex((x) => r.request().url().endsWith(`/${String(x["id"])}`));
    if (i >= 0) links.splice(i, 1);
    return r.fulfill({ status: 204 });
  });
}

async function open(page: Page, locale: string, width: number): Promise<void> {
  await page.setViewportSize({ width, height: 844 });
  if (locale === "zh-CN") await page.addInitScript(() => localStorage.setItem("orcie.locale", "zh-CN"));
  await signInAsOwner(page.request);
  await mock(page);
  await page.goto("/people");
  await expect(page.getByTestId("person-row").first()).toBeVisible();
  await expect(page.getByTestId("link-row").first()).toBeVisible();
}

for (const locale of ["en", "zh-CN"] as const) for (const width of [390, 1280] as const) {
  test(`people rows keep keyboard focus (${locale}, ${width} px)`, async ({ page }) => {
    await open(page, locale, width);
    await check(page, "people");
    const ann = page.locator('[data-testid="person-row"][data-id="p_ann"]');

    // Make owner: focus goes to Cancel; Cancel and Confirm both return to the role button, which then offers Make member.
    const change = ann.getByTestId("person-role-change");
    await expect(change).toHaveAttribute("data-to", "owner");
    await press(change);
    await expect(ann.getByTestId("person-role-cancel")).toBeFocused();
    await check(page, "make owner");
    await press(ann.getByTestId("person-role-cancel"));
    await expect(change).toBeFocused();
    await press(change);
    await press(ann.getByTestId("person-role-confirm"));
    await expect(change).toBeFocused();
    await expect(change).toHaveAttribute("data-to", "member");
    // And back, so the rest of the walk still has a member.
    await press(change);
    await press(ann.getByTestId("person-role-confirm"));
    await expect(change).toBeFocused();
    await expect(change).toHaveAttribute("data-to", "owner");

    // Reset password: focus goes to the link; Done returns to Reset password.
    await press(ann.getByTestId("person-reset"));
    await expect(ann.getByTestId("person-reset-url")).toBeFocused();
    await check(page, "reset link");
    await press(ann.getByTestId("person-reset-done"));
    await expect(ann.getByTestId("person-reset")).toBeFocused();

    // Turn off: Cancel takes focus, Escape closes; confirming lands on Approve, and Approve lands on Turn off.
    await press(ann.getByTestId("person-disable"));
    await expect(ann.getByTestId("person-disable-cancel")).toBeFocused();
    await expect(ann.getByRole("group")).toBeVisible();
    await check(page, "turn off confirm");
    await page.keyboard.press("Escape");
    await expect(ann.getByTestId("person-disable")).toBeFocused();
    await press(ann.getByTestId("person-disable"));
    await press(ann.getByTestId("person-disable-confirm"));
    await expect(ann.getByTestId("person-approve")).toBeFocused();
    await press(ann.getByTestId("person-approve"));
    await expect(ann.getByTestId("person-disable")).toBeFocused();

    // Sign out a session: Cancel takes focus, Escape closes; confirming moves to the session left.
    const annSession = page.locator('[data-testid="session-row"][data-id="sess_bbbbbbbbbbbbbbbb"]');
    await press(annSession.getByTestId("session-revoke"));
    await expect(annSession.getByTestId("session-revoke-cancel")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(annSession.getByTestId("session-revoke")).toBeFocused();
    await press(annSession.getByTestId("session-revoke"));
    await press(annSession.getByTestId("session-revoke-confirm"));
    await expect(annSession).toHaveCount(0);
    await expect.poll(() => focused(page)).toMatch(/^(session-revoke|signins-title)$/);
    await check(page, "after sign out");
  });

  test(`invites and invite links keep keyboard focus (${locale}, ${width} px)`, async ({ page }) => {
    await open(page, locale, width);

    // New invite: the email field takes focus; Cancel returns; creating lands on the join link, Done returns to Invite.
    await press(page.getByTestId("invite-new"));
    await expect(page.getByTestId("invite-email")).toBeFocused();
    await check(page, "invite form");
    await press(page.getByTestId("invite-cancel"));
    await expect(page.getByTestId("invite-new")).toBeFocused();
    await press(page.getByTestId("invite-new"));
    await page.keyboard.type("new@example.test");
    await press(page.getByTestId("invite-create"));
    await expect(page.getByTestId("invite-join-url")).toBeFocused();
    await check(page, "invite made");
    await press(page.getByTestId("invite-join-done"));
    await expect(page.getByTestId("invite-new")).toBeFocused();

    // Edit an invite: the checked role takes focus; Cancel and Save return to Edit.
    const row = page.locator('[data-testid="invite-row"][data-id="aa11aa11aa11aa11"]');
    await press(row.getByTestId("invite-edit"));
    await expect(row.getByTestId("access-role-member")).toBeFocused();
    await check(page, "invite edit");
    await press(row.getByTestId("invite-edit-cancel"));
    await expect(row.getByTestId("invite-edit")).toBeFocused();
    await press(row.getByTestId("invite-edit"));
    await press(row.getByTestId("invite-edit-save"));
    await expect(row.getByTestId("invite-edit")).toBeFocused();

    // Revoke: Cancel takes focus, Escape closes; confirming removes the row and lands on Invite.
    await press(row.getByTestId("invite-revoke"));
    await expect(row.getByTestId("invite-revoke-cancel")).toBeFocused();
    await check(page, "invite revoke confirm");
    await page.keyboard.press("Escape");
    await expect(row.getByTestId("invite-revoke")).toBeFocused();
    await press(row.getByTestId("invite-revoke"));
    await press(row.getByTestId("invite-revoke-confirm"));
    await expect(row).toHaveCount(0);
    await expect(page.getByTestId("invite-new")).toBeFocused();

    // Invite links: the same path.
    await press(page.getByTestId("link-new"));
    await expect(page.getByTestId("link-single")).toBeFocused();
    await check(page, "link form");
    await press(page.getByTestId("link-cancel"));
    await expect(page.getByTestId("link-new")).toBeFocused();
    await press(page.getByTestId("link-new"));
    await press(page.getByTestId("link-create"));
    await expect(page.getByTestId("link-url")).toBeFocused();
    await check(page, "link made");
    await press(page.getByTestId("link-done"));
    await expect(page.getByTestId("link-new")).toBeFocused();
    const link = page.locator('[data-testid="link-row"][data-id="l1"]');
    await press(link.getByTestId("link-revoke"));
    await expect(link.getByTestId("link-revoke-cancel")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(link.getByTestId("link-revoke")).toBeFocused();
    await press(link.getByTestId("link-revoke"));
    await press(link.getByTestId("link-revoke-confirm"));
    await expect(link).toHaveCount(0);
    await expect(page.getByTestId("link-new")).toBeFocused();
  });
}
