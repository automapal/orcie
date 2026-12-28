import { expect, request as pwRequest, test, type Browser, type Cookie, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { ownServer } from "./own-server";

// #1639 [automapal-orcie-fe-2]: sidebar search and per-person pins, in the browser, against the real routes (GET/PUT /api/me/pins),
// on a server of this spec's own. Search: Ctrl/Cmd+K opens the switcher with its search box focused, a CJK substring (对接) finds
// 飞书对接 there and in the sidebar search, and Esc clears it. Pins: a member pins, unpins and reorders from the row menu; the
// order survives a reload and shows in a second browser signed in as the same member; another member's pins don't change; and
// a member who loses access to a pinned room no longer sees it, under Pinned or anywhere else.
const srv = ownServer("fe2-1639-pins");
test.beforeAll(async () => { await srv.setup(); });
test.afterAll(async () => { await srv.teardown(); });

const token = () => fs.readFileSync(path.join(srv.dataDir(), "service-token"), "utf8").trim();
interface Who { id: string; csrf: string; cookies: Cookie[]; call: (method: string, route: string, body?: unknown) => Promise<{ status: number; json: any }> }
/** A new session (test login) for the owner or a person: each call is a new device. */
async function login(as: { as: "owner" } | { as: "person"; email: string }): Promise<Who> {
  const req = await pwRequest.newContext({ baseURL: srv.base() });
  expect((await req.post("/api/test/login", { data: as, headers: { authorization: `Bearer ${token()}` } })).status()).toBe(200);
  const me = (await (await req.get("/api/session")).json()) as { csrfToken: string; personId: string };
  const cookies = (await req.storageState()).cookies;
  const call = async (method: string, route: string, body?: unknown) => {
    const r = await req.fetch(route, { method, headers: { "x-csrf-token": me.csrfToken }, ...(body !== undefined ? { data: body } : {}) });
    const text = await r.text();
    return { status: r.status(), json: text ? JSON.parse(text) : undefined };
  };
  return { id: me.personId, csrf: me.csrfToken, cookies, call };
}
async function open(browser: Browser, who: Who): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.addCookies(who.cookies);
  const page = await ctx.newPage();
  await page.goto(`${srv.base()}/`);
  await expect(page.getByTestId("sidebar-search")).toBeVisible();
  return page;
}
const row = (scope: ReturnType<Page["getByTestId"]> | Page, id: string) => scope.locator(`[data-testid="conversation-item"][data-id="${id}"]`);
/** The ids under Pinned, top first. */
const pinned = (page: Page) => page.getByTestId("section-pinned").getByTestId("conversation-item").evaluateAll((els) => els.map((e) => e.getAttribute("data-id")));
async function menu(page: Page, id: string, item: "row-menu-pin" | "row-menu-up" | "row-menu-down") {
  await row(page, id).first().click({ button: "right" });
  const m = page.getByTestId("row-menu");
  await expect(m).toHaveAttribute("data-id", id);
  await m.getByTestId(item).click();
  await expect(m).toHaveCount(0);
}

let owner: Who, ann: Who, bob: Who;
const rooms: Record<string, string> = {};
test.beforeAll(async () => {
  owner = await login({ as: "owner" });
  for (const title of ["飞书对接", "Alpha", "Bravo", "Charlie"]) {
    const r = await owner.call("POST", "/api/rooms", { title, agentIds: ["echo"] });
    expect(r.status, JSON.stringify(r.json)).toBeLessThan(300);
    rooms[title] = r.json.id as string;
  }
  const person = async (email: string) => {
    const p = await login({ as: "person", email });
    expect((await owner.call("PATCH", `/api/people/${p.id}`, { state: "approved" })).status).toBe(200);
    expect((await owner.call("PUT", `/api/people/${p.id}/access`, { role: "member", canSend: true, rooms: Object.values(rooms), agents: ["echo"] })).status).toBe(200);
    return p;
  };
  ann = await person("ann-1639@example.test");
  bob = await person("bob-1639@example.test");
});

test("#1639 search: Ctrl/Cmd+K focuses the switcher's search, a CJK substring finds the room, Esc clears", async ({ browser }) => {
  const page = await open(browser, owner);
  const feishu = rooms["飞书对接"]!;
  for (const mod of ["Control", "Meta"]) {
    await page.locator("body").click({ position: { x: 900, y: 400 } });
    await page.keyboard.press(`${mod}+k`);
    const input = page.getByTestId("quick-switch-input");
    await expect(input).toBeFocused();
    await input.pressSequentially("对接");
    await expect(page.getByTestId("quick-switch-option").filter({ hasText: "飞书对接" }).first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("quick-switch")).toHaveCount(0);
  }

  // The sidebar's own search box: a substring in the middle of the name, then Esc empties it and every room is back.
  const box = page.getByTestId("sidebar-search");
  await box.fill("对接");
  await expect(row(page, feishu)).toBeVisible();
  await expect(row(page, rooms.Alpha!)).toHaveCount(0);
  await box.fill("书对");
  await expect(row(page, feishu)).toBeVisible();
  await box.fill("对接不存在");
  await expect(page.getByTestId("sidebar-search-status")).toHaveText("No matches");
  await box.fill("对接");
  await box.press("Escape");
  await expect(box).toHaveValue("");
  await expect(row(page, rooms.Alpha!)).toBeVisible();
  await expect(row(page, feishu)).toBeVisible();
  await expect(page.getByTestId("sidebar-search-status")).toHaveText("");
  await page.context().close();
});

test("#1639 pins: pin, unpin and reorder survive a reload, show in a second browser, and leave another member's pins alone", async ({ browser }) => {
  const { Alpha: a, Bravo: b, Charlie: c } = rooms as Record<string, string>;
  // Bob has pins of his own first; nothing Ann does may change them.
  expect((await bob.call("PUT", "/api/me/pins", { pins: [c, a] })).json).toEqual({ pins: [c, a] });

  const page = await open(browser, ann);
  await expect(page.getByTestId("section-pinned")).toHaveCount(0);
  await menu(page, a!, "row-menu-pin");
  await menu(page, b!, "row-menu-pin");
  await menu(page, c!, "row-menu-pin");
  await expect.poll(() => pinned(page)).toEqual([a, b, c]);
  await expect(page.getByTestId("sidebar-pins-status")).toHaveText("Pinned Charlie");
  // A pinned room shows only under Pinned, not again under Rooms.
  await expect(row(page, c!)).toHaveCount(1);
  await expect.poll(async () => (await ann.call("GET", "/api/me/pins")).json).toEqual({ pins: [a, b, c] });

  // Reorder (Charlie up to the top, by the menu and by Alt+ArrowUp) and unpin Bravo.
  await menu(page, c!, "row-menu-up");
  await expect.poll(() => pinned(page)).toEqual([a, c, b]);
  await row(page.getByTestId("section-pinned"), c!).focus();
  await page.keyboard.press("Alt+ArrowUp");
  await expect.poll(() => pinned(page)).toEqual([c, a, b]);
  await expect(page.getByTestId("sidebar-pins-status")).toHaveText("Moved Charlie to 1 of 3");
  await menu(page, b!, "row-menu-pin");
  await expect.poll(() => pinned(page)).toEqual([c, a]);
  await expect.poll(async () => (await ann.call("GET", "/api/me/pins")).json).toEqual({ pins: [c, a] });

  // A reload reads them back from the server, in that order; Bravo is back under Rooms.
  await page.reload();
  await expect.poll(() => pinned(page)).toEqual([c, a]);
  await expect(row(page, b!)).toHaveCount(1);
  await expect(row(page.getByTestId("section-pinned"), b!)).toHaveCount(0);

  // A second browser (a new sign-in, no shared storage) for the same member shows the same pins.
  const other = await open(browser, await login({ as: "person", email: "ann-1639@example.test" }));
  expect(await other.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("orcie.pins.")))).toEqual([]);
  await expect.poll(() => pinned(other)).toEqual([c, a]);
  await other.context().close();

  // Bob's pins are as he left them, and his sidebar shows his own order.
  expect((await bob.call("GET", "/api/me/pins")).json).toEqual({ pins: [c, a] });
  const bobPage = await open(browser, bob);
  await expect.poll(() => pinned(bobPage)).toEqual([c, a]);
  await bobPage.context().close();
  await page.context().close();
});

test("#1639 pins: a member who loses access to a pinned room no longer sees it", async ({ browser }) => {
  const { Alpha: a, Bravo: b, Charlie: c } = rooms as Record<string, string>;
  expect((await ann.call("PUT", "/api/me/pins", { pins: [b, a] })).json).toEqual({ pins: [b, a] });
  expect((await bob.call("PUT", "/api/me/pins", { pins: [b] })).json).toEqual({ pins: [b] });
  const page = await open(browser, ann);
  await expect.poll(() => pinned(page)).toEqual([b, a]);

  // The owner takes Bravo away from Ann only.
  expect((await owner.call("PUT", `/api/people/${ann.id}/access`, { role: "member", canSend: true, rooms: [rooms["飞书对接"], a, c], agents: ["echo"] })).status).toBe(200);
  await page.reload();
  await expect.poll(() => pinned(page)).toEqual([a]);
  await expect(row(page, b!)).toHaveCount(0);
  await page.getByTestId("sidebar-search").fill("Bravo");
  await expect(page.getByTestId("sidebar-search-status")).toHaveText("No matches");
  expect((await ann.call("GET", "/api/me/pins")).json).toEqual({ pins: [a] });
  // Bob still has Bravo, pinned.
  expect((await bob.call("GET", "/api/me/pins")).json).toEqual({ pins: [b] });
  await page.context().close();
});
