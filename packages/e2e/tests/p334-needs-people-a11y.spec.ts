import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page, type Route } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #334 [automapal-orcie-fe-2]: a11y pass on Needs you and People, the same checks as #331, at 1280 and 390, in English and
// 简体中文. Each busy button stays focusable (focus never falls to <body>) and a second press in the same tick sends nothing;
// focus stays on the button after a refusal; Escape does nothing while a write runs and, once idle, closes or cancels; what a
// change did is said in a live region that is always there; tap targets are 44px at 390; nothing scrolls sideways; axe
// (ORCIE_AXE=<axe.min.js>, WCAG 2.2 AA plus best practice) finds nothing. The routes are stubbed; each held write waits for
// `release()`.
test.use({ bypassCSP: true, reducedMotion: "reduce" });
const AXE = process.env.ORCIE_AXE && existsSync(process.env.ORCIE_AXE) ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
async function axeClean(page: Page, label: string) {
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
    const r = await w.axe.run({ exclude: [['[data-testid="open-needs"]']] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  });
  expect(v, label).toEqual([]);
}
/** The focused control's testid, and the id of the card or row it is in. */
const focused = (page: Page) => page.evaluate(() => {
  const e = document.activeElement as HTMLElement | null;
  const row = e?.closest("[data-id]")?.getAttribute("data-id");
  return `${e?.dataset.testid ?? e?.tagName.toLowerCase()}${row ? "@" + row : ""}`;
});
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
/** Buttons and fields under `root` shorter than 44px (link-styled buttons are inline text, so not counted). */
const small = (page: Page, root: string) => page.evaluate((sel) => Array.from(document.querySelectorAll<HTMLElement>(`${sel} button:not(.link):not(.gs-link), ${sel} input:not([type=hidden]):not([type=checkbox]):not([type=radio]), ${sel} textarea`))
  .filter((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height < 44; })
  .map((e) => `${e.dataset.testid ?? e.tagName} ${Math.round(e.getBoundingClientRect().height)}`), root);
/** Two presses in one tick, before React re-renders the first one's busy state. */
const twice = (el: HTMLElement) => { el.click(); el.click(); };

function hold() {
  let go: () => void = () => {};
  const gate = new Promise<void>((r) => { go = r; });
  return { gate, release: () => go() };
}

const iso = (m: number) => new Date(Date.now() + m * 60000).toISOString();
async function mockNeeds(page: Page) {
  const list: Record<string, unknown>[] = [
    { id: 11, agentId: "echo", conversationId: "x", kind: "approval", state: "open", urgency: "high", title: "Run the deploy", action: "deploy prod", options: ["approve", "deny"], tainted: true, createdAt: iso(-5), expiresAt: iso(600) },
    { id: 12, agentId: "echo", conversationId: "x", kind: "decision", state: "open", urgency: "normal", title: "Which colour?", options: ["Blue", "Green"], createdAt: iso(-10) },
    { id: 13, agentId: "echo", conversationId: "x", kind: "input", state: "open", urgency: "low", title: "What is the staging URL?", createdAt: iso(-20) },
  ];
  const sent = { writes: 0, refuse: false, gates: [] as ReturnType<typeof hold>[] };
  await page.route(/\/api\/requests(\?|$)/, (r: Route) => {
    const st = new URL(r.request().url()).searchParams.get("state") ?? "open";
    const rows = list.filter((q) => (st === "history" ? !["open", "snoozed", "fyi"].includes(q.state as string) : q.state === st));
    return r.fulfill({ json: { requests: rows, openCount: list.filter((q) => q.state === "open").length } });
  });
  await page.route(/\/api\/requests\/\d+\/(answer|snooze|dismiss)$/, async (r: Route) => {
    sent.writes++;
    const h = hold(); sent.gates.push(h); await h.gate;
    if (sent.refuse) return r.fulfill({ status: 409, json: { error: "request_not_open" } });
    const [, id, what] = /\/(\d+)\/(\w+)$/.exec(new URL(r.request().url()).pathname)!;
    const q = list.find((x) => x.id === Number(id))!;
    Object.assign(q, what === "snooze" ? { state: "snoozed", snoozedUntil: iso(60) } : what === "dismiss" ? { state: "dismissed" } : { state: "answered", answer: JSON.parse(r.request().postData() ?? "{}").answer });
    return r.fulfill({ json: q });
  });
  await page.route(/\/api\/promises(\?|$)/, (r: Route) => r.fulfill({ json: { promises: [] } }));
  return sent;
}

async function mockPeople(page: Page) {
  const people = [
    { id: "owner", displayName: "Olivia Owner", email: "owner@example.test", state: "approved", role: "owner", lastSeenAt: iso(-1) },
    { id: "p_ann", displayName: "Ann Lee", email: "ann@example.test", state: "approved", role: "member", canSend: true, grants: { rooms: [], agents: [] }, lastSeenAt: iso(-60) },
  ];
  const sessions = [
    { id: "sess_aaaaaaaaaaaaaaaa", personId: "owner", createdAt: iso(-600), lastUsedAt: iso(-1), current: true, secondFactorPassed: true },
    { id: "sess_bbbbbbbbbbbbbbbb", personId: "p_ann", createdAt: iso(-900), lastUsedAt: iso(-60), current: false, secondFactorPassed: false },
  ];
  const sent = { states: 0, role: 0, revokes: 0, refuse: false, gates: [] as ReturnType<typeof hold>[] };
  const next = async () => { const h = hold(); sent.gates.push(h); await h.gate; };
  await page.route(/\/api\/people(\?|$)/, (r) => r.fulfill({ json: { people } }));
  await page.route(/\/api\/people\/[^/]+$/, async (r) => {
    const p = people.find((x) => r.request().url().endsWith(`/${x.id}`));
    if (r.request().method() === "GET" || !p) return p ? r.fulfill({ json: p }) : r.fallback();
    sent.states++; await next();
    const body = r.request().postDataJSON() as { state?: string } | null;
    if (body?.state) p.state = body.state;
    return r.fulfill({ json: p });
  });
  // D3667 §4 (Q195) [automapal-orcie-fe-4]: Make owner / Make member replaces Edit access.
  await page.route(/\/api\/people\/[^/]+\/role$/, async (r) => {
    sent.role++; await next();
    const p = people.find((x) => r.request().url().endsWith(`/${x.id}/role`));
    const body = r.request().postDataJSON() as { role?: string } | null;
    if (p && body?.role) p.role = body.role;
    return r.fulfill({ json: {} });
  });
  await page.route(/\/api\/sessions(\?|$)/, (r) => r.fulfill({ json: { sessions } }));
  await page.route(/\/api\/sessions\/[^/]+\/revoke$/, async (r) => {
    sent.revokes++; await next();
    if (sent.refuse) return r.fulfill({ status: 403, json: { error: "forbidden" } });
    const i = sessions.findIndex((s) => r.request().url().includes(`/${s.id}/`));
    if (i >= 0) sessions.splice(i, 1);
    return r.fulfill({ json: {} });
  });
  return sent;
}

for (const [w, h] of [[1280, 800], [390, 844]] as const) for (const zh of [false, true]) {
  const at = `${w}${zh ? " zh-CN" : ""}`;
  const setup = async (page: Page) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width: w, height: h });
    if (zh) await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
  };

  test(`#334 needs: busy answers, refusal focus, Escape, live status, targets, axe, ${at}`, async ({ page }) => {
    await setup(page);
    const sent = await mockNeeds(page);
    await page.goto("/needs");
    await expect(page.getByTestId("request-card")).toHaveCount(3);
    const card = (id: number) => page.locator(`[data-id="${id}"]`);
    const status = page.getByTestId("needs-status");
    await expect(status).toHaveAttribute("role", "status");
    await expect(status).toHaveText("");
    if (w === 390) expect(await small(page, '[data-testid="needs-page"]')).toEqual([]);
    expect(await overflow(page)).toBe(0);
    await axeClean(page, `${at} open`);

    // A tainted Approve's first press arms it; Escape takes that back, focus stays on it.
    const approve = card(11).getByTestId("request-option").first();
    await approve.focus();
    await page.keyboard.press("Enter");
    await expect(approve).toHaveText(zh ? "仍然批准" : "Approve anyway");
    const armed = await approve.textContent();
    await page.keyboard.press("Escape");
    await expect(approve).not.toHaveText(armed!);
    await expect(approve).toBeFocused();
    await expect.poll(() => sent.writes).toBe(0);

    // Snooze opens its choices; Escape leaves them with focus on Snooze.
    await card(12).getByTestId("request-snooze").focus();
    await page.keyboard.press("Enter");
    await expect.poll(() => focused(page)).toBe("request-snooze-for@12");
    await page.keyboard.press("Escape");
    await expect(card(12).getByTestId("request-snooze-for")).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("request-snooze@12");

    // Snooze for 1 hour pressed twice: one write; the choice keeps focus, Escape does nothing while it runs.
    await page.keyboard.press("Enter");
    const hour = card(12).getByTestId("request-snooze-for").first();
    await expect(hour).toBeFocused();
    await hour.evaluate(twice);
    await expect(hour).toHaveAttribute("aria-disabled", "true");
    await expect(card(12).getByTestId("request-snooze-cancel")).toHaveAttribute("aria-disabled", "true");
    await expect(hour).toBeFocused();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Enter");
    await expect(hour).toBeVisible();
    await expect.poll(() => sent.writes).toBe(1);
    sent.gates[0]!.release();
    await expect(card(12)).toHaveCount(0);
    await expect(status).toHaveText(zh ? "已将请求 #12 稍后提醒。" : "Request #12 snoozed.");

    // A refused answer: focus stays on Send (never <body>), the error is said, and the status is cleared.
    sent.refuse = true;
    const text = card(13).getByTestId("request-text");
    await text.fill("https://staging.example");
    const send = card(13).getByTestId("request-send");
    await send.focus();
    await send.evaluate(twice);
    await expect(send).toHaveAttribute("aria-disabled", "true");
    await expect(text).toHaveAttribute("readonly", "");
    await expect(send).toBeFocused();
    await expect(status).toHaveText("");
    await expect.poll(() => sent.writes).toBe(2);
    sent.gates[1]!.release();
    await expect(card(13).getByTestId("request-error")).toBeVisible();
    await expect(send).toHaveAttribute("aria-disabled", "false");
    await expect.poll(() => focused(page)).toMatch(/^request-(send|text)@13$/);
    expect(await overflow(page)).toBe(0);
    await axeClean(page, `${at} refused`);

    // Tried again: one write, then said in the status region.
    sent.refuse = false;
    await send.evaluate(twice);
    await expect.poll(() => sent.writes).toBe(3);
    sent.gates[2]!.release();
    await expect(card(13)).toHaveCount(0);
    await expect(status).toHaveText(zh ? "已回复请求 #13。" : "Request #13 answered.");
  });

  test(`#334 people: busy confirms, refusal focus, Escape, live status, targets, axe, ${at}`, async ({ page }) => {
    await setup(page);
    const sent = await mockPeople(page);
    await page.goto("/people");
    const ann = page.getByTestId("person-row").filter({ hasText: "Ann Lee" });
    await expect(ann.getByTestId("person-disable")).toBeVisible();
    const status = page.getByTestId("people-status");
    await expect(status).toHaveAttribute("role", "status");
    await expect(status).toHaveText("");
    if (w === 390) expect(await small(page, '[data-testid="people-page"]')).toEqual([]);
    expect(await overflow(page)).toBe(0);
    await axeClean(page, `${at} list`);

    // Turn off asks; Escape goes back with focus on Turn off.
    await ann.getByTestId("person-disable").focus();
    await page.keyboard.press("Enter");
    await expect(ann.getByTestId("person-disable-cancel")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(ann.getByTestId("person-disable-confirm")).toHaveCount(0);
    await expect(ann.getByTestId("person-disable")).toBeFocused();

    // Confirm pressed twice: one PATCH; the strip stays with focus on the confirm, Cancel and Escape do nothing while it runs.
    await page.keyboard.press("Enter");
    const confirm = ann.getByTestId("person-disable-confirm");
    await confirm.focus();
    await confirm.evaluate(twice);
    await expect(confirm).toHaveAttribute("aria-disabled", "true");
    await expect(ann.getByTestId("person-disable-cancel")).toHaveAttribute("aria-disabled", "true");
    await expect(confirm).toBeFocused();
    await page.keyboard.press("Escape");
    await ann.getByTestId("person-disable-cancel").evaluate((el: HTMLElement) => el.click());
    await expect(confirm).toBeVisible();
    await expect(confirm).toBeFocused();
    await expect.poll(() => sent.states).toBe(1);
    sent.gates[0]!.release();
    await expect.poll(() => focused(page)).toBe("person-approve@p_ann");
    await expect(status).toHaveText(zh ? "已停用 Ann Lee。" : "Ann Lee is turned off.");

    // Turn back on twice: one PATCH, it keeps focus while it runs, then focus on Turn off and the status says so.
    const approve = ann.getByTestId("person-approve");
    await approve.evaluate(twice);
    await expect(approve).toHaveAttribute("aria-disabled", "true");
    await expect(approve).toBeFocused();
    await expect.poll(() => sent.states).toBe(2);
    sent.gates[1]!.release();
    await expect.poll(() => focused(page)).toBe("person-disable@p_ann");
    await expect(status).toHaveText(zh ? "已重新启用 Ann Lee。" : "Ann Lee is turned back on.");

    // Make owner (Q195): Escape cancels with focus on Make owner; Confirm twice is one write, and Escape waits while it runs.
    const change = ann.getByTestId("person-role-change");
    await change.focus();
    await page.keyboard.press("Enter");
    await expect(ann.getByTestId("person-role-cancel")).toBeFocused();
    if (w === 390) expect(await small(page, '[data-testid="people-page"]')).toEqual([]);
    await axeClean(page, `${at} make owner`);
    await page.keyboard.press("Escape");
    await expect(ann.getByTestId("person-role-confirm")).toHaveCount(0);
    await expect(change).toBeFocused();
    await page.keyboard.press("Enter");
    const yes = ann.getByTestId("person-role-confirm");
    await yes.focus();
    await yes.evaluate(twice);
    await expect(yes).toHaveAttribute("aria-disabled", "true");
    await expect(ann.getByTestId("person-role-cancel")).toHaveAttribute("aria-disabled", "true");
    await expect(yes).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(yes).toBeVisible();
    await expect.poll(() => sent.role).toBe(1);
    sent.gates[2]!.release();
    await expect(yes).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("person-role-change@p_ann");
    await expect(status).toHaveText(zh ? "Ann Lee 现在是所有者。" : "Ann Lee is now an owner.");

    // Ending a sign-in that is refused: the strip closes, focus goes back to End sign-in, and the error is said.
    sent.refuse = true;
    const sess = page.locator('[data-testid="session-row"]').filter({ hasText: "Ann Lee" });
    await sess.getByTestId("session-revoke").focus();
    await page.keyboard.press("Enter");
    const end = sess.getByTestId("session-revoke-confirm");
    await end.focus();
    await end.evaluate(twice);
    await expect(end).toHaveAttribute("aria-disabled", "true");
    await expect(end).toBeFocused();
    await expect.poll(() => sent.revokes).toBe(1);
    sent.gates[3]!.release();
    await expect(page.getByTestId("people-error")).toBeVisible();
    await expect.poll(() => focused(page)).toMatch(/^session-revoke(@|$)/);
    await expect(status).toHaveText("");
    expect(await overflow(page)).toBe(0);
    await axeClean(page, `${at} refused`);

    // Tried again it goes through and is said.
    sent.refuse = false;
    await page.keyboard.press("Enter");
    await sess.getByTestId("session-revoke-confirm").evaluate(twice);
    await expect.poll(() => sent.revokes).toBe(2);
    sent.gates[4]!.release();
    await expect(sess).toHaveCount(0);
    await expect(status).toHaveText(zh ? "已结束 Ann Lee 的一次登录。" : "Ended a sign-in for Ann Lee.");
  });
}
