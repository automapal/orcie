import { expect, request as pwRequest, test, type APIRequestContext, type Browser, type Cookie, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { ownServer } from "./own-server";

// #1672 [automapal-orcie-fe-2]: the browser side of the d1672 criteria, on a server of this spec's own (be-3 covers the API).
//  (19) a member who holds agent.configure on agent B only (a person policy) can edit B, and agent C shows no edit UI;
//  (20) the same for room.manage on room X vs room Y;
//  (22) the agent and room settings list the people with access;
//  (25) the owner revokes the policy while the member's page is open, and the edit UI goes within 5 s with no reload.
// "Edit UI" is what App.tsx gates on these grants: for an agent, the header's managed-profile button and its ManagedAgentProfile
// (with the access table); for a room, the room's access table and RoomAdminsPanel's manage controls (no room-admins-readonly).
const srv = ownServer("fe2-1672-access");
test.beforeAll(async () => { await srv.setup(); });
test.afterAll(async () => { await srv.teardown(); });

const token = () => fs.readFileSync(path.join(srv.dataDir(), "service-token"), "utf8").trim();
type Call = (method: string, route: string, body?: unknown) => Promise<{ status: number; json: any }>;
interface Who { id: string; cookies: Cookie[]; call: Call }
const caller = (req: APIRequestContext, csrf: string): Call => async (method, route, body) => {
  const r = await req.fetch(route, { method, headers: { "x-csrf-token": csrf }, ...(body !== undefined ? { data: body } : {}) });
  const text = await r.text();
  return { status: r.status(), json: text ? JSON.parse(text) : undefined };
};
async function person(email: string): Promise<Who> {
  const req = await pwRequest.newContext({ baseURL: srv.base() });
  expect((await req.post("/api/test/login", { data: { as: "person", email }, headers: { authorization: `Bearer ${token()}` } })).status()).toBe(200);
  const me = (await (await req.get("/api/session")).json()) as { csrfToken: string; personId: string };
  return { id: me.personId, cookies: (await req.storageState()).cookies, call: caller(req, me.csrfToken) };
}
async function open(browser: Browser, cookies: Cookie[]): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await ctx.addCookies(cookies);
  const page = await ctx.newPage();
  await page.goto(`${srv.base()}/`);
  await expect(page.getByTestId("sidebar-search")).toBeVisible();
  return page;
}
const row = (page: Page, id: string) => page.locator(`[data-testid="conversation-item"][data-id="${id}"]`).first();
/** The member's own DM with the agent named `name`, under their direct chats. */
const memberDm = (page: Page, name: string) => page.getByTestId("section-member-direct").getByTestId("conversation-item").filter({ hasText: name }).first();

let owner: Who & { cookies: Cookie[] }, ann: Who;
const agents: Record<"B" | "C", { id: string; name: string; dmId: string }> = {} as never;
const rooms: Record<"X" | "Y", string> = {} as never;
const policy: { agent?: string; room?: string } = {};
// Known gaps on main (#1672), kept as expected failures so CI stays green and flips red once fixed: then drop the test.fail line.
const GAP_ORG = "#1672 gap: GET /api/org lists only D125-managed agents, not agents a member holds agent.configure on by policy";
const GAP_ADMINS = "#1672 gap: RoomAdminsPanel reads canManage only when it opens, not on policy.changed";

test.beforeAll(async () => {
  const o = await srv.owner();
  const ownerId = ((await (await o.request.get("/api/session")).json()) as { personId: string }).personId;
  owner = { id: ownerId, cookies: o.cookies, call: caller(o.request, o.csrf) };
  for (const [k, name] of [["B", "Bea1672"], ["C", "Cyd1672"]] as const) {
    const r = await owner.call("POST", "/api/agents", { name, providerId: "fake" });
    expect(r.status, JSON.stringify(r.json)).toBe(201);
    agents[k] = { id: r.json.id, name: r.json.name, dmId: r.json.dmId };
  }
  for (const [k, title] of [["X", "Xray 1672"], ["Y", "Yankee 1672"]] as const) {
    const r = await owner.call("POST", "/api/rooms", { title, agentIds: ["echo"] });
    expect(r.status, JSON.stringify(r.json)).toBeLessThan(300);
    rooms[k] = r.json.id;
  }
  ann = await person("ann-1672@example.test");
  expect((await owner.call("PATCH", `/api/people/${ann.id}`, { state: "approved" })).status).toBe(200);
  const access = await owner.call("PUT", `/api/people/${ann.id}/access`,
    { role: "member", canSend: true, rooms: [rooms.X, rooms.Y], agents: [agents.B.id, agents.C.id] });
  expect(access.status, JSON.stringify(access.json)).toBe(200);
  const grant = async (perm: string, resource: string) => {
    const r = await owner.call("POST", "/api/policies", { principal: `person:${ann.id}`, effect: "allow", perm, resource });
    expect(r.status, JSON.stringify(r.json)).toBe(201);
    return r.json.id as string;
  };
  policy.agent = await grant("agent.configure", `agent:${agents.B.id}`);
  policy.room = await grant("room.manage", `room:${rooms.X}`);
});

test("(19) agent.configure on B only: the member can edit B, and C shows no edit UI", async ({ browser }) => {
  test.fail(true, GAP_ORG);
  const page = await open(browser, ann.cookies);
  await memberDm(page, agents.C.name).click();
  await expect(page.getByTestId("member-dm-note")).toBeVisible();
  await expect(page.getByTestId("managed-profile")).toHaveCount(0);
  await expect(page.getByTestId("managed-agent-profile")).toHaveCount(0);
  await expect(page.getByTestId("edit-profile")).toHaveCount(0);

  await memberDm(page, agents.B.name).click();
  // Gap on main: /api/org lists only D125-managed agents, so a policy-only agent.configure never makes B "managed" in the web.
  await expect(page.getByTestId("managed-profile")).toBeVisible();
  await page.getByTestId("managed-profile").click();
  const panel = page.getByTestId("managed-agent-profile");
  await expect(panel).toHaveAttribute("data-agent", agents.B.id);
  await expect(panel.getByTestId("access-who")).toBeVisible();
  await page.context().close();
});

test("(20) room.manage on X only: the member manages X, and Y shows no edit UI", async ({ browser }) => {
  const page = await open(browser, ann.cookies);
  await row(page, rooms.Y).click();
  await expect(page.getByTestId("room-admins")).toBeVisible();
  await expect(page.getByTestId("access-who")).toHaveCount(0);
  await page.getByTestId("room-admins").click();
  await expect(page.getByTestId("room-admins-readonly")).toBeVisible();
  await page.keyboard.press("Escape");

  await row(page, rooms.X).click();
  await expect(page.getByTestId("access-who")).toBeVisible();
  await page.getByTestId("room-admins").click();
  await expect(page.getByTestId("room-admins-list")).toBeVisible();
  await expect(page.getByTestId("room-admins-readonly")).toHaveCount(0);
  await page.context().close();
});

test("(22) the agent and room settings show the people with access", async ({ browser }) => {
  const page = await open(browser, owner.cookies);
  // The owner's agent settings for B.
  await row(page, agents.B.dmId).click();
  await page.getByTestId("edit-profile").click();
  const who = page.getByTestId("access-who");
  await who.getByTestId("access-who-toggle").click();
  await expect(who.getByTestId("access-row-role:owner")).toBeVisible();
  await expect(who.getByTestId(`access-row-person:${ann.id}`)).toBeVisible();
  await expect(who.getByTestId(`access-cell-person:${ann.id}-agent.configure`)).toHaveAttribute("data-effect", "allow");
  await expect(who.getByTestId("access-remove").first()).toBeVisible();
  // ...and C's, where Ann holds no configure policy.
  await page.keyboard.press("Escape");
  await row(page, agents.C.dmId).click();
  await page.getByTestId("edit-profile").click();
  const whoC = page.getByTestId("access-who");
  await whoC.getByTestId("access-who-toggle").click();
  await expect(whoC.getByTestId("access-row-role:owner")).toBeVisible();
  await expect(whoC.getByTestId(`access-cell-person:${ann.id}-agent.configure`)).toHaveCount(0);

  // The owner's room settings for X.
  await page.goto(`${srv.base()}/`);
  await row(page, rooms.X).click();
  const roomWho = page.getByTestId("access-who");
  await roomWho.getByTestId("access-who-toggle").click();
  await expect(roomWho.getByTestId("access-row-role:owner")).toBeVisible();
  await expect(roomWho.getByTestId(`access-row-person:${ann.id}`)).toBeVisible();
  await expect(roomWho.getByTestId(`access-cell-person:${ann.id}-room.manage`)).toHaveAttribute("data-effect", "allow");
  await page.context().close();

  // The member's read-only view of X's table lists people too, with no owner controls.
  const m = await open(browser, ann.cookies);
  await row(m, rooms.X).click();
  const mWho = m.getByTestId("access-who");
  await mWho.getByTestId("access-who-toggle").click();
  await expect(mWho.getByTestId(`access-row-person:${ann.id}`)).toBeVisible();
  await expect(mWho.getByTestId(`access-cell-person:${ann.id}-room.manage`)).toHaveAttribute("data-effect", "allow");
  await expect(mWho.getByTestId("access-remove")).toHaveCount(0);
  await expect(mWho.getByTestId("access-add")).toHaveCount(0);
  await m.context().close();
});

/** Marks the page, so a reload (which drops the mark) fails the test. */
const mark = (page: Page) => page.evaluate(() => { (window as unknown as { __d1672: number }).__d1672 = 1; });
const marked = (page: Page) => page.evaluate(() => (window as unknown as { __d1672?: number }).__d1672 === 1);

test("(25) revoking room.manage while X is open removes the edit UI within 5 s, with no reload", async ({ browser }) => {
  test.fail(true, GAP_ADMINS);
  const page = await open(browser, ann.cookies);
  await row(page, rooms.X).click();
  await expect(page.getByTestId("access-who")).toBeVisible();
  await page.getByTestId("room-admins").click();
  await expect(page.getByTestId("room-admins-list")).toBeVisible();
  await expect(page.getByTestId("room-admins-readonly")).toHaveCount(0);
  await mark(page);

  expect((await owner.call("DELETE", `/api/policies/${policy.room}`)).status).toBe(204);
  await expect(page.getByTestId("access-who")).toHaveCount(0, { timeout: 5000 });
  // Gap on main: RoomAdminsPanel loads canManage only when it opens, so an open panel keeps its manage controls.
  await expect(page.getByTestId("room-admins-readonly")).toBeVisible({ timeout: 5000 });
  expect(await marked(page)).toBe(true);
  await page.context().close();
});

test("(25) revoking agent.configure while B is open removes the edit UI within 5 s, with no reload", async ({ browser }) => {
  test.fail(true, GAP_ORG);
  const page = await open(browser, ann.cookies);
  await memberDm(page, agents.B.name).click();
  // Needs (19): without the managed-profile button there is no edit UI to revoke.
  await expect(page.getByTestId("managed-profile")).toBeVisible();
  await page.getByTestId("managed-profile").click();
  await expect(page.getByTestId("managed-agent-profile").getByTestId("access-who")).toBeVisible();
  await mark(page);

  expect((await owner.call("DELETE", `/api/policies/${policy.agent}`)).status).toBe(204);
  await expect(page.getByTestId("managed-profile")).toHaveCount(0, { timeout: 5000 });
  await expect(page.getByTestId("access-who")).toHaveCount(0, { timeout: 5000 });
  expect(await marked(page)).toBe(true);
  await page.context().close();
});
