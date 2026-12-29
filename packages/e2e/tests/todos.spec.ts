import { expect, request as pwRequest, test, type Browser, type Cookie, type Page } from "@playwright/test";
import type { TodoBody, TodoCard, TodoListBody, TodoSource } from "@orcie/contract";
import fs from "node:fs";
import path from "node:path";
import { ownServer } from "./own-server";

// #1669 To-dos (d1669 §7) [automapal-orcie-fe-3]: the To-dos section of Needs you, end to end, at 1280 and 390 px in en and
// zh-CN. A real member who manages no agent and a real owner, on a server of this spec's own, with real rooms; only the to-do
// routes are answered here, since the server gets them in be's slice 2 (1677 adds the contract and the table, not the routes).
// Covered: the sidebar badge (needs-count) and todos-count before and after each action, a member with only to-dos (no
// request tabs, no /api/requests read), Done, Rework and Reject each with a note (the POST body), the polite status after
// each, a busy button that keeps focus and turns back a second press, a 409 read plainly as an alert, the room link opening
// a real room, the section above an owner's requests, and axe (when ORCIE_AXE points at axe.min.js). Per-field visibility,
// tainted, past-the-edge and 44 px targets are fe2-1669-todos-ui.spec.ts's, so they are not repeated here; between the two
// tests below every width x language pair still runs once. Test ids are the spec 08 ones.
const srv = ownServer("fe3-todos");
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

const SIZES = [{ width: 1280, height: 800 }, { width: 390, height: 844 }] as const;
const LANGS = ["en", "zh-CN"] as const;
// The words the page says, per language (apps/web/src/i18n/{en,zh-CN}.json, todos.*).
const STR = {
  en: {
    done: (t: string) => `Marked “${t}” done. The agent has been told.`, rework: (t: string) => `Asked for rework on “${t}”. The agent has been told.`,
    reject: (t: string) => `Rejected “${t}”. The agent has been told.`, closed: "This to-do is already closed: it was handled, taken back or expired.",
    noAccess: "Completing this tells the agent; it does not give it any access.", behalf: "on behalf of Ann Example", heading: "To-dos",
  },
  "zh-CN": {
    done: (t: string) => `已将“${t}”标记为完成，已通知智能体。`, rework: (t: string) => `已要求返工“${t}”，已通知智能体。`,
    reject: (t: string) => `已拒绝“${t}”，已通知智能体。`, closed: "此待办已关闭：它已被处理、收回或过期。",
    noAccess: "完成此项只会通知智能体，不会给它任何访问权限。", behalf: "代表 Ann Example", heading: "待办",
  },
} as const;

let ownerCookies: Cookie[];
let memberCookies: Cookie[];
let roomId = "";
let roomTitle = "";
let ownerId = "";
let memberId = "";
test.beforeAll(async () => {
  const o = await srv.owner();
  ownerCookies = o.cookies;
  ownerId = ((await (await o.request.get(srv.base() + "/api/session")).json()) as { personId: string }).personId;
  const call = async (method: string, route: string, body?: unknown) => {
    const r = await o.request.fetch(srv.base() + route, { method, headers: { "x-csrf-token": o.csrf }, ...(body !== undefined ? { data: body } : {}) });
    return { status: r.status(), json: (await r.json().catch(() => undefined)) as any };
  };
  roomTitle = "Operations and release coordination";
  const r = await call("POST", "/api/rooms", { title: roomTitle, agentIds: ["echo"] });
  expect(r.status, JSON.stringify(r.json)).toBeLessThan(300);
  roomId = r.json.id as string;
  // A member who manages no agent: without to-dos they get no Needs you at all (spec 08, #1317), so the to-dos alone bring it.
  const token = fs.readFileSync(path.join(srv.dataDir(), "service-token"), "utf8").trim();
  const req = await pwRequest.newContext({ baseURL: srv.base() });
  expect((await req.post("/api/test/login", { data: { as: "person", email: "bo-todos@example.test" }, headers: { authorization: `Bearer ${token}` } })).status()).toBe(200);
  const me = (await (await req.get("/api/session")).json()) as { personId: string };
  memberId = me.personId;
  expect((await call("PATCH", `/api/people/${me.personId}`, { state: "approved" })).status).toBe(200);
  expect((await call("PUT", `/api/people/${me.personId}/access`, { role: "member", canSend: true, rooms: [roomId], agents: ["echo"] })).status).toBe(200);
  memberCookies = (await req.storageState()).cookies;
  await req.dispose();
});

// Typed as the contract's TodoCard, so this stub stops compiling when the contract changes.
const card = (id: string, title: string, recipientId: string, over: Partial<TodoCard> = {}, src: Partial<TodoSource> = {}): TodoCard => ({
  id, state: "open", title, recipientId,
  source: { conversationId: roomId, roomTitle, agentId: "echo", agentName: "Echo", onBehalfOf: { id: "p_ann", name: "Ann Example" }, ...src },
  body: "The probe timeout goes from 5 s to 15 s and a retry is added.", action: "Review and merge the MR",
  links: [{ label: "MR 12", url: "https://git.example.com/group/project/-/merge_requests/12" }], due: "2026-12-30", createdAt: "2026-12-20T10:00:00Z", ...over,
});

/** The to-do routes of d1669 §2 on this page: GET lists the open ones; an action closes one, or answers 409 for an id in
 *  `closed`; `hold` makes the next action wait until it is released. Also counts reads of /api/requests. */
async function todoRoutes(page: Page, open: readonly TodoCard[], closed: string[] = []) {
  const s = { open: [...open] as TodoCard[], posts: [] as { path: string; body: unknown }[], requestReads: 0, hold: undefined as Promise<void> | undefined };
  await page.route("**/api/requests**", (route) => { s.requestReads++; return route.continue(); });
  await page.route("**/api/todos**", async (route) => {
    const req = route.request();
    if (req.method() === "GET") return route.fulfill({ json: { todos: s.open } satisfies TodoListBody });
    const m = /\/api\/todos\/([^/]+)\/(complete|rework|reject)$/.exec(new URL(req.url()).pathname);
    if (!m) return route.fulfill({ status: 404, json: { error: "not_found" } });
    s.posts.push({ path: new URL(req.url()).pathname, body: req.postDataJSON() });
    if (s.hold) { const h = s.hold; s.hold = undefined; await h; }
    if (closed.includes(m[1]!)) return route.fulfill({ status: 409, json: { error: "todo_closed" } });
    const td = s.open.find((x) => x.id === m[1])!;
    s.open = s.open.filter((x) => x.id !== m[1]);
    const state = m[2] === "complete" ? "done" : m[2] === "rework" ? "rework" : "rejected";
    return route.fulfill({ json: { todo: { ...td, state, handledAt: "2026-12-28T12:00:00Z" } } satisfies TodoBody });
  });
  return s;
}

async function open(browser: Browser, cookies: Cookie[], lang: string, size: { width: number; height: number }): Promise<Page> {
  const ctx = await browser.newContext({ viewport: size, hasTouch: size.width < 600, isMobile: size.width < 600, bypassCSP: true });
  await ctx.addCookies(cookies);
  await ctx.addInitScript((l) => { try { localStorage.setItem("orcie.locale", l); } catch { /* none */ } }, lang);
  return ctx.newPage();
}
const noSideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

// The member's full flow runs at en 1280 and zh-CN 390; the owner's at the other two pairs.
for (const [lang, size] of [["en", SIZES[0]], ["zh-CN", SIZES[1]]] as const) {
    test(`todos: a member with only to-dos, Done, Rework and Reject with a note, the count, a 409 (${lang}, ${size.width})`, async ({ browser }) => {
      const s = STR[lang];
      const phone = size.width < 600;
      const page = await open(browser, memberCookies, lang, size);
      const t = { done: "Merge the deploy fix", rework: "Check the invoice total", reject: "Book the venue", gone: "Renew the certificate" };
      const routes = await todoRoutes(page, [card("td_done", t.done, memberId), card("td_rework", t.rework, memberId, { due: undefined }, { onBehalfOf: undefined }),
        card("td_reject", t.reject, memberId, { tainted: true }), card("td_gone", t.gone, memberId)], ["td_gone"]);
      await page.goto(`${srv.base()}/`);
      await expect(page.locator("html")).toHaveAttribute("lang", lang);

      // The badge counts the to-dos (this member answers no requests), and Needs you opens on them alone.
      await expect(page.getByTestId("needs-count")).toHaveText("4");
      await page.getByTestId("open-needs").click();
      await expect(page.getByTestId("needs-page")).toBeVisible();
      const section = page.getByTestId("todos-section");
      await expect(section).toBeVisible();
      await expect(section.getByRole("heading", { level: 2 })).toContainText(s.heading);
      await expect(page.getByTestId("todos-count")).toHaveText("4");
      await expect(page.getByTestId("todo-card")).toHaveCount(4);
      await expect(page.getByTestId("needs-tab")).toHaveCount(0);

      const byId = (id: string) => page.locator(`[data-testid="todo-card"][data-id="${id}"]`);
      const first = byId("td_done");
      await expect(first.getByTestId("todo-behalf")).toContainText(s.behalf);
      await expect(first.getByTestId("todo-due")).toContainText("2026");
      await expect(first.getByTestId("todo-no-access")).toHaveText(s.noAccess);
      await expect(first.getByTestId("todo-link")).toHaveAttribute("target", "_blank");
      await expect(byId("td_rework").getByTestId("todo-behalf")).toHaveCount(0);
      await expect(byId("td_rework").getByTestId("todo-due")).toHaveCount(0);
      // Each button is named by its word and described by the card (agent, title, the no-access line).
      await expect(first.getByTestId("todo-done")).toHaveAccessibleDescription(new RegExp(t.done));
      await expect(first.getByRole("textbox")).toHaveAccessibleName(/.+/);
      expect(await axe(page, "[data-testid='todos-section']")).toEqual([]);

      // Done by keyboard with a note; the answer is held, so the busy button is aria-disabled, keeps focus and a second press
      // sends nothing. Then the card leaves, the counts drop and the status says so.
      let release!: () => void;
      routes.hold = new Promise<void>((r) => { release = r; });
      await first.getByTestId("todo-note").fill("Merged, thanks");
      await first.getByTestId("todo-done").focus();
      await page.keyboard.press("Enter");
      await expect(first.getByTestId("todo-done")).toHaveAttribute("aria-disabled", "true");
      await expect(first.getByTestId("todo-done")).toBeFocused();
      await page.keyboard.press("Enter");
      release();
      await expect(byId("td_done")).toHaveCount(0);
      await expect(page.getByTestId("todos-status")).toHaveText(s.done(t.done));
      await expect(page.getByTestId("todos-count")).toHaveText("3");
      if (!phone) await expect(page.getByTestId("needs-count")).toHaveText("3");

      // Rework and Reject, each with a note.
      await byId("td_rework").getByTestId("todo-note").fill("Use the March figures");
      await byId("td_rework").getByTestId("todo-rework").click();
      await expect(byId("td_rework")).toHaveCount(0);
      await expect(page.getByTestId("todos-status")).toHaveText(s.rework(t.rework));
      await byId("td_reject").getByTestId("todo-note").fill("Not this quarter");
      await byId("td_reject").getByTestId("todo-reject").click();
      await expect(byId("td_reject")).toHaveCount(0);
      await expect(page.getByTestId("todos-status")).toHaveText(s.reject(t.reject));
      await expect(page.getByTestId("todos-count")).toHaveText("1");
      if (!phone) await expect(page.getByTestId("needs-count")).toHaveText("1");

      // One already closed elsewhere: a 409 is said plainly as an alert on the card, which stays; the count does not move.
      const gone = byId("td_gone");
      await gone.getByTestId("todo-done").click();
      await expect(gone.getByTestId("todo-error")).toHaveText(s.closed);
      await expect(gone.getByRole("alert")).toHaveText(s.closed);
      await expect(gone.getByTestId("todo-done")).not.toHaveAttribute("aria-disabled", "true");
      await expect(page.getByTestId("todos-count")).toHaveText("1");
      expect(await axe(page, "[data-testid='todos-section']")).toEqual([]);

      expect(routes.posts).toEqual([
        { path: "/api/todos/td_done/complete", body: { note: "Merged, thanks" } },
        { path: "/api/todos/td_rework/rework", body: { note: "Use the March figures" } },
        { path: "/api/todos/td_reject/reject", body: { note: "Not this quarter" } },
        { path: "/api/todos/td_gone/complete", body: {} },
      ]);
      expect(routes.requestReads, "a member with only to-dos never reads /api/requests").toBe(0);
      expect(await noSideways(page), "no sideways scroll").toBe(true);

      // The room link opens the room the to-do came from.
      await gone.getByTestId("todo-room").click();
      await expect(page).toHaveURL(new RegExp(roomId));
      await page.context().close();
    });
}

for (const lang of LANGS) {
  test(`todos: an owner's badge adds the to-dos, and the section sits above the requests (${lang})`, async ({ browser }) => {
    const s = STR[lang];
    const size = lang === "en" ? SIZES[1] : SIZES[0];
    const page = await open(browser, ownerCookies, lang, size);
    const routes = await todoRoutes(page, [card("td_o1", "Sign the contract", ownerId), card("td_o2", "Approve the budget", ownerId)]);
    await page.goto(`${srv.base()}/`);
    await expect(page.getByTestId("needs-count")).toHaveText("2");
    await page.getByTestId("open-needs").click();
    await expect(page.getByTestId("todos-count")).toHaveText("2");
    const tab = page.getByTestId("needs-tab").first();
    await expect(tab).toBeVisible();
    const above = await page.getByTestId("todos-section").evaluate((sec, t) => !!(sec.compareDocumentPosition(t as Node) & Node.DOCUMENT_POSITION_FOLLOWING), await tab.elementHandle());
    expect(above, "to-dos above the requests").toBe(true);
    await page.locator('[data-testid="todo-card"][data-id="td_o2"]').getByTestId("todo-note").fill("Over the limit");
    await page.locator('[data-testid="todo-card"][data-id="td_o2"]').getByTestId("todo-reject").click();
    await expect(page.getByTestId("todos-status")).toHaveText(s.reject("Approve the budget"));
    await expect(page.getByTestId("todos-count")).toHaveText("1");
    if (size.width >= 600) await expect(page.getByTestId("needs-count")).toHaveText("1");
    expect(routes.posts).toEqual([{ path: "/api/todos/td_o2/reject", body: { note: "Over the limit" } }]);
    expect(await noSideways(page), "no sideways scroll").toBe(true);
    expect(await axe(page, "[data-testid='needs-page']")).toEqual([]);
    await page.context().close();
  });
}
