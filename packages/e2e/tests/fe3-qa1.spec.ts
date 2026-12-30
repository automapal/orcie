import { expect, request as pwRequest, test, type Browser, type Cookie, type Locator, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { ownServer } from "./own-server";

// QA-1 [automapal-orcie-fe-3]: People → Roles & policies used by an owner who passed 2FA; a real member with fewer perms; policy.changed
// applied live to an open member page (no reload) and back; sidebar search and pins at 390 px in en and zh-CN. Test ids are only
// the spec 08 §1.2 ones (open-org, org-chart, quick-switch*, conversation-item); everything else is found by role and accessible
// name, which is what a screen reader user meets. Axe runs when ORCIE_AXE points at axe.min.js.
const srv = ownServer("fe3-qa1");
test.beforeAll(async () => { await srv.setup(); });
test.afterAll(async () => { await srv.teardown(); });

const AXE = process.env.ORCIE_AXE && fs.existsSync(process.env.ORCIE_AXE) ? fs.readFileSync(process.env.ORCIE_AXE, "utf8") : "";
async function axe(page: Page, include: string): Promise<string[]> {
  if (!AXE) return [];
  await page.addScriptTag({ content: AXE });
  return page.evaluate(async (sel) => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
    const r = await w.axe.run({ include: [sel] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`);
  }, include);
}

const token = () => fs.readFileSync(path.join(srv.dataDir(), "service-token"), "utf8").trim();
type Call = (method: string, route: string, body?: unknown) => Promise<{ status: number; json: any }>;
interface Who { id: string; cookies: Cookie[]; call: Call }
async function login(email: string): Promise<Who> {
  const req = await pwRequest.newContext({ baseURL: srv.base() });
  expect((await req.post("/api/test/login", { data: { as: "person", email }, headers: { authorization: `Bearer ${token()}` } })).status()).toBe(200);
  const me = (await (await req.get("/api/session")).json()) as { csrfToken: string; personId: string };
  const call: Call = async (method, route, body) => {
    const r = await req.fetch(route, { method, headers: { "x-csrf-token": me.csrfToken }, ...(body !== undefined ? { data: body } : {}) });
    const text = await r.text();
    return { status: r.status(), json: text ? JSON.parse(text) : undefined };
  };
  return { id: me.personId, cookies: (await req.storageState()).cookies, call };
}
async function open(browser: Browser, cookies: Cookie[], lang: string, touch = false): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: touch, isMobile: touch, bypassCSP: true });
  await ctx.addCookies(cookies);
  await ctx.addInitScript((l) => { try { localStorage.setItem("orcie.locale", l); } catch { /* none */ } }, lang);
  const page = await ctx.newPage();
  await page.goto(`${srv.base()}/`);
  return page;
}
const noSideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const row = (scope: Locator | Page, id: string) => scope.locator(`[data-testid="conversation-item"][data-id="${id}"]`);

// The words the page shows, per language (apps/web/src/i18n/{en,zh-CN}.json).
const STR = {
  en: {
    search: "Search conversations", none: "No matches", pinnedSection: "Pinned", pin: "Pin", unpin: "Unpin", menu: (t: string) => `${t} options`,
    pinned: (t: string) => `Pinned ${t}`, unpinned: (t: string) => `Unpinned ${t}`, moved: (t: string, p: number, n: number) => `Moved ${t} to ${p} of ${n}`,
    rolesPolicies: "Roles & policies", roles: "Roles", member: "Member", off: (p: string) => `Turn off ${p}`, on: (p: string) => `Turn on ${p}`,
    seeAgent: "See the agent", turnedOff: (p: string) => `${p} turned off.`, turnedOn: (p: string) => `${p} turned on.`,
  },
  "zh-CN": {
    search: "搜索对话", none: "没有匹配项", pinnedSection: "已置顶", pin: "置顶", unpin: "取消置顶", menu: (t: string) => `${t} 选项`,
    pinned: (t: string) => `已置顶 ${t}`, unpinned: (t: string) => `已取消置顶 ${t}`, moved: (t: string, p: number, n: number) => `已将 ${t} 移到第 ${p} 位（共 ${n} 个）`,
    rolesPolicies: "角色和策略", roles: "角色", member: "成员", off: (p: string) => `关闭 ${p}`, on: (p: string) => `开启 ${p}`,
    seeAgent: "查看智能体", turnedOff: (p: string) => `已关闭“${p}”。`, turnedOn: (p: string) => `已开启“${p}”。`,
  },
} as const;
const LIVE_MS = 3_000;
const said = (page: Page, text: string) => page.getByRole("status").filter({ hasText: text });

let ownerCookies: Cookie[];
let ownerCall: Call;
let ann: Who;
const rooms: Record<string, string> = {};
test.beforeAll(async () => {
  const o = await srv.owner();
  ownerCookies = o.cookies;
  ownerCall = async (method, route, body) => {
    const r = await o.request.fetch(srv.base() + route, { method, headers: { "x-csrf-token": o.csrf }, ...(body !== undefined ? { data: body } : {}) });
    const text = await r.text();
    return { status: r.status(), json: text ? JSON.parse(text) : undefined };
  };
  for (const title of ["飞书对接", "Alpha", "Bravo", "Charlie", "Delta", "Echo room", "Foxtrot", "Golf", "Hotel", "India"]) {
    const r = await ownerCall("POST", "/api/rooms", { title, agentIds: ["echo"] });
    expect(r.status, JSON.stringify(r.json)).toBeLessThan(300);
    rooms[title] = r.json.id as string;
  }
  ann = await login("ann-qa1@example.test");
  expect((await ownerCall("PATCH", `/api/people/${ann.id}`, { state: "approved" })).status).toBe(200);
  expect((await ownerCall("PUT", `/api/people/${ann.id}/access`, { role: "member", canSend: true, rooms: Object.values(rooms), agents: ["echo"] })).status).toBe(200);
  const r = await ownerCall("GET", "/api/roles");
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  memberPerms = (r.json.roles as { role: string; perms: string[] }[]).find((x) => x.role === "member")!.perms;
  expect(memberPerms).toContain("agents.view");
});
// The roles test narrows the shared member role; put it back even when the test fails halfway, so a retry starts from the same role.
// PUT /api/roles/member also deletes the role's stored `*` denies that Roles & policies' "Turn off" adds (role-perms setOff).
let memberPerms: string[];
test.afterEach(async () => {
  expect((await ownerCall("PUT", "/api/roles/member", { perms: memberPerms })).status).toBe(200);
});

for (const lang of ["en", "zh-CN"] as const) {
  test(`QA-1 roles: owner (2FA passed) narrows member in the browser; an open member page follows live, then back (${lang}, 390)`, async ({ browser }) => {
    const s = STR[lang];
    const member = await open(browser, ann.cookies, lang);
    await expect(member.getByRole("searchbox", { name: s.search })).toBeVisible();
    expect((await ann.call("GET", "/api/session")).json.perms).toContain("agents.view");
    await expect(member.getByTestId("open-org")).toHaveCount(1);
    await member.evaluate(() => { (window as unknown as { __qa1: number }).__qa1 = 1; });

    const owner = await open(browser, ownerCookies, lang);
    await owner.goto(`${srv.base()}/people`);
    // People → Roles & policies (#1672 slice 5): the Member tab's built-in "See the agent" row. Turning it off stores an
    // agent.view `*` deny for role:member, which is the agents.view key (LEGACY_KEY); the policy.changed event makes an open
    // member page read its session again.
    const roles = owner.getByRole("region", { name: s.rolesPolicies, exact: true });
    const memberTab = roles.getByRole("tablist", { name: s.roles, exact: true }).getByRole("tab", { name: s.member, exact: true });
    await memberTab.click();
    await expect(memberTab).toHaveAttribute("aria-selected", "true");
    const panel = roles.getByRole("tabpanel", { name: s.member, exact: true });
    // Member has one built-in "See the agent" row per resource scope; each button stores the same agent.view `*` deny,
    // so turning one off turns them all off.
    const turnOff = panel.getByRole("button", { name: s.off(s.seeAgent), exact: true });
    const turnOn = panel.getByRole("button", { name: s.on(s.seeAgent), exact: true });
    const rowsN = await turnOff.count();
    expect(rowsN).toBeGreaterThan(0);
    await turnOff.first().click();
    await expect(said(owner, s.turnedOff(s.seeAgent))).toHaveCount(1);
    await expect(turnOn).toHaveCount(rowsN);
    await expect(turnOff).toHaveCount(0);
    await expect(roles.getByRole("alert")).toHaveCount(0);
    expect(await noSideways(owner)).toBe(true);
    expect(await axe(owner, "main")).toEqual([]);

    // Live: no reload on the member page (the marker survives), and the org entry goes. The wait is shorter than the 5 s
    // session poll (App.tsx pollMs), so only the policy.changed event can pass it.
    await expect(member.getByTestId("open-org")).toHaveCount(0, { timeout: LIVE_MS });
    expect(await member.evaluate(() => (window as unknown as { __qa1?: number }).__qa1)).toBe(1);
    // A fresh member session agrees, after a reload, and the org page by URL does not open either.
    expect((await ann.call("GET", "/api/session")).json.perms).not.toContain("agents.view");
    await member.reload();
    await expect(member.getByRole("searchbox", { name: s.search })).toBeVisible();
    await expect(member.getByTestId("open-org")).toHaveCount(0);
    await member.goto(`${srv.base()}/org`);
    await expect(member.getByTestId("org-chart")).toHaveCount(0);
    await member.goto(`${srv.base()}/`);
    await expect(member.getByRole("searchbox", { name: s.search })).toBeVisible();
    await member.evaluate(() => { (window as unknown as { __qa1: number }).__qa1 = 2; });

    // Give it back: the member page shows it again, live.
    await turnOn.first().click();
    await expect(said(owner, s.turnedOn(s.seeAgent))).toHaveCount(1);
    await expect(turnOff).toHaveCount(rowsN);
    await expect(turnOn).toHaveCount(0);
    await expect(roles.getByRole("alert")).toHaveCount(0);
    await expect(member.getByTestId("open-org")).toHaveCount(1, { timeout: LIVE_MS });
    expect(await member.evaluate(() => (window as unknown as { __qa1?: number }).__qa1)).toBe(2);
    expect((await ann.call("GET", "/api/session")).json.perms).toContain("agents.view");
    await member.context().close();
    await owner.context().close();
  });
}

for (const lang of ["en", "zh-CN"] as const) {
  test(`QA-1 search + pins at 390 (${lang}): search, Esc, row menu by keyboard and long-press, reorder, unpin, menu inside the viewport`, async ({ browser }) => {
    const s = STR[lang];
    expect((await ann.call("PUT", "/api/me/pins", { pins: [] })).status).toBe(200);
    const { Alpha: a, Bravo: b, India: last } = rooms as Record<string, string>;

    // Touch-first: the search box hands off to the switcher, whose input takes focus; a CJK substring finds the room, Enter opens it.
    const phone = await open(browser, ann.cookies, lang, true);
    await phone.getByRole("searchbox", { name: s.search }).tap();
    const qs = phone.getByTestId("quick-switch-input");
    await expect(qs).toBeFocused();
    await qs.pressSequentially("对接");
    await expect(phone.getByTestId("quick-switch-option").filter({ hasText: "飞书对接" }).first()).toBeVisible();
    expect(await noSideways(phone)).toBe(true);
    expect(await axe(phone, "[data-testid='quick-switch']")).toEqual([]);
    await phone.keyboard.press("Enter");
    await expect(phone.getByTestId("quick-switch")).toHaveCount(0);
    await expect(phone).toHaveURL(new RegExp(rooms["飞书对接"]!));
    await phone.context().close();

    // Not touch-first: the box filters the list; no match is said; Esc clears.
    const page = await open(browser, ann.cookies, lang);
    const box = page.getByRole("searchbox", { name: s.search });
    await expect(box).toBeVisible();
    await box.fill("对接");
    await expect(row(page, rooms["飞书对接"]!)).toBeVisible();
    await expect(row(page, a!)).toHaveCount(0);
    await box.fill("zzz-none");
    await expect(said(page, s.none)).toHaveCount(1);
    expect(await noSideways(page)).toBe(true);
    await box.press("Escape");
    await expect(box).toHaveValue("");
    await expect(row(page, a!)).toBeVisible();

    const pinnedSection = page.getByRole("region", { name: s.pinnedSection, exact: true });
    const pinned = () => pinnedSection.locator('[data-testid="conversation-item"]').evaluateAll((els) => els.map((e) => e.getAttribute("data-id")));
    const menuFor = (title: string) => page.getByRole("menu", { name: s.menu(title), exact: true });

    // Keyboard: Shift+F10 opens the menu with Pin focused, Enter pins; it is said, and focus comes back to the row.
    await row(page, a!).focus();
    await page.keyboard.press("Shift+F10");
    await expect(menuFor("Alpha").getByRole("menuitem", { name: s.pin, exact: true })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect.poll(pinned).toEqual([a]);
    await expect(said(page, s.pinned("Alpha"))).toHaveCount(1);
    await expect(row(pinnedSection, a!)).toBeFocused();

    // Touch: a long press on the last row opens its menu; the menu sits inside the viewport.
    await row(page, last!).scrollIntoViewIfNeeded();
    await row(page, last!).dispatchEvent("touchstart", { touches: [] });
    const lastMenu = menuFor("India");
    await expect(lastMenu).toBeVisible({ timeout: 3_000 });
    const mb = (await lastMenu.boundingBox())!;
    expect(mb.y + mb.height, "row menu bottom inside viewport").toBeLessThanOrEqual(844);
    expect(mb.x + mb.width, "row menu right inside viewport").toBeLessThanOrEqual(390);
    expect(await axe(page, "[role='menu']")).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);

    // Pin Bravo by right click, then Alt+ArrowUp moves it to the top; unpin Alpha.
    await row(page, b!).click({ button: "right" });
    await menuFor("Bravo").getByRole("menuitem", { name: s.pin, exact: true }).click();
    await expect.poll(pinned).toEqual([a, b]);
    await row(pinnedSection, b!).focus();
    await page.keyboard.press("Alt+ArrowUp");
    await expect.poll(pinned).toEqual([b, a]);
    await expect(said(page, s.moved("Bravo", 1, 2))).toHaveCount(1);
    await row(pinnedSection, a!).click({ button: "right" });
    await menuFor("Alpha").getByRole("menuitem", { name: s.unpin, exact: true }).click();
    await expect.poll(pinned).toEqual([b]);
    await expect(said(page, s.unpinned("Alpha"))).toHaveCount(1);
    await expect.poll(async () => (await ann.call("GET", "/api/me/pins")).json).toEqual({ pins: [b] });

    // Search while pinned: the pinned room is still findable, once.
    await box.fill("Bravo");
    await expect(row(page, b!)).toHaveCount(1);
    await box.press("Escape");
    expect(await noSideways(page)).toBe(true);
    expect(await axe(page, "body")).toEqual([]);
    await page.context().close();
  });
}
