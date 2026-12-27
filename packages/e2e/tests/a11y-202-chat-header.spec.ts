// #202 a11y pass [automapal-orcie-fe]: the chat header (Stop, the member list, a manager's Add), with its avatars and dots.
// After every action, Escape included, keyboard focus lands on what is shown then (never <body>): Stop -> the composer once
// the turn ends; Add -> the next Add, then the member list's summary after the last; Escape -> the summary. Nothing scrolls
// sideways; at 1280 and 390, in en and zh-CN, by keyboard. The repo has no axe-core: if ORCIE_AXE names an axe.min.js file,
// each step is also checked with axe (WCAG 2.2 AA plus best practice) and must have no violations.
import { existsSync, readFileSync } from "node:fs";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

test.use({ bypassCSP: true });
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
const focused = (page: Page) => page.evaluate(() => { const e = document.activeElement as HTMLElement | null; return e?.dataset.testid ?? e?.tagName.toLowerCase(); });
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const letters = () => Math.random().toString(36).slice(2, 7);

const srv = ownServer("a11y-202-chat-header");

test.describe("#202 chat header a11y", () => {
  test.describe.configure({ mode: "serial" });
  let member: { cookies: Awaited<ReturnType<BrowserContext["cookies"]>>; id: string } | undefined;
  let general = "", dm = "", room = "";
  let managed: string[] = [];
  test.beforeAll(async ({ browser }) => {
    await srv.setup();
    const { request, cookies, csrf } = await srv.owner();
    const headers = { [CSRF]: csrf };
    // Hiring is capped at 10 agents an hour, so the four runs share these four agents.
    const make = async (name: string) => {
      const r = await request.post("/api/agents", { data: { name, providerId: "fake" }, headers });
      expect(r.status(), name).toBe(201);
      return ((await r.json()) as { id: string }).id;
    };
    const [ada, bo, qa, ops] = [await make("ada"), await make("bo"), await make("qa"), await make("ops")];
    managed = [qa!, ops!];
    const convs = ((await (await request.get("/api/conversations")).json()) as { conversations: { id: string; kind: string; memberIds: string[] }[] }).conversations;
    dm = convs.find((c) => c.kind === "owner-dm" && c.memberIds.includes(ada!))!.id;
    room = ((await (await request.post("/api/rooms", { data: { title: "header room", agentIds: [ada, bo] }, headers })).json()) as { id: string }).id;
    general = ((await (await request.get("/api/conversations")).json()) as { conversations: { id: string; kind: string }[] }).conversations.find((c) => c.kind === "room")!.id;
    // A member (Pat) joins through a one-person link with read-and-send on #General, as in d125-room-add-ui.
    const ctx = await browser.newContext();
    await ctx.addCookies(cookies);
    const page = await ctx.newPage();
    await page.goto(`${srv.base()}/people`);
    const links = page.getByTestId("invite-links");
    await links.getByTestId("link-new").click();
    await links.getByTestId("access-role-member").click();
    await links.getByTestId("access-room").first().check();
    await links.getByTestId("link-create").click();
    const path = new URL(await links.getByTestId("link-url").inputValue()).pathname;
    await links.getByTestId("link-done").click();
    await ctx.close();
    const mctx = await browser.newContext();
    const m = await mctx.newPage();
    await m.goto(`${srv.base()}${path}`);
    await m.getByTestId("join-password-email").fill("pat202@example.test");
    await m.getByTestId("join-password-password").fill("member long password");
    await m.getByTestId("join-password-submit").click();
    await expect(m.getByTestId("conversation-list")).toBeVisible();
    const people = ((await (await request.get("/api/people")).json()) as { people: { id: string; role: string; state: string }[] }).people;
    member = { cookies: await mctx.cookies(), id: people.find((p) => p.role === "member" && p.state === "approved")!.id };
    await mctx.close();
    for (const id of managed) {
      const body = { org: { managerPerson: member.id } };
      const ask = await request.patch(`/api/agents/${id}`, { data: body, headers });
      if (ask.status() === 409) {
        const list = ((await ask.json()) as { agents: { id: string }[] }).agents.map((a) => a.id);
        expect((await request.patch(`/api/agents/${id}`, { data: { ...body, confirmAgents: list }, headers })).status()).toBe(200);
      } else expect(ask.status()).toBe(200);
    }
  });
  test.afterAll(async () => { await srv.teardown(); });

  for (const [width, height] of [[1280, 800], [390, 844]] as const) for (const locale of ["en", "zh-CN"] as const) {
    test(`${width} ${locale}: Stop, the member list and Add, focus after each action, Escape, axe`, async ({ page, browser }) => {
      const { request, csrf, cookies } = await srv.owner();
      const headers = { [CSRF]: csrf };
      // The run before added Pat's two agents to #General; take them out so they are offered again.
      for (const id of managed) expect([204, 404]).toContain((await request.delete(`/api/rooms/${general}/members/${id}`, { headers })).status());
      await page.setViewportSize({ width, height });
      await page.context().addCookies(cookies);
      await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), locale);

      // Stop: focus stays on it while the stop is sent; when the turn ends (Stop goes), focus goes to the composer.
      await page.goto(`${srv.base()}/c/${dm}`);
      const box = page.getByTestId("composer-input");
      await expect(box).toBeVisible();
      await axeClean(page, "dm");
      expect(await overflow(page)).toBeLessThanOrEqual(0);
      expect((await srv.control("POST", "/api/test/block")).status).toBe(200);
      try {
        await box.focus();
        await page.keyboard.type(`stop me ${letters()}`);
        await page.keyboard.press("Enter");
        const stop = page.getByTestId("stop");
        await expect(stop).toBeVisible({ timeout: 10_000 });
        await axeClean(page, "working");
        expect(await overflow(page)).toBeLessThanOrEqual(0);
        await stop.focus();
        await page.keyboard.press("Enter");
        await expect(stop).toHaveCount(0, { timeout: 10_000 });
        await expect.poll(() => focused(page)).toBe("composer-input");
      } finally { await srv.control("POST", "/api/test/release"); }

      // The owner's room: Enter opens the member list, Escape closes it onto its summary. Hidden on a phone (fe3-rooms-a11y).
      await page.goto(`${srv.base()}/c/${room}`);
      await expect(box).toBeVisible();
      await axeClean(page, "room");
      expect(await overflow(page)).toBeLessThanOrEqual(0);
      const stack = page.getByTestId("member-stack");
      if (width > 480) {
        await stack.focus();
        await page.keyboard.press("Enter");
        await expect(page.getByTestId("member-row")).toHaveCount(2);
        await axeClean(page, "member list");
        expect(await focused(page)).toBe("member-stack"); // the rows hold no control: Escape from the open list's summary
        await page.keyboard.press("Escape");
        await expect(page.getByTestId("member-menu")).not.toHaveAttribute("open", "");
        expect(await focused(page)).toBe("member-stack");
      } else await expect(stack).toBeHidden();

      // A member who manages two agents adds both to #General by keyboard: focus goes to the next Add, then to the summary.
      const mctx = await browser.newContext({ viewport: { width, height }, bypassCSP: true });
      try {
        await mctx.addCookies(member!.cookies);
        await mctx.addInitScript((l) => localStorage.setItem("orcie.locale", l), locale);
        const m = await mctx.newPage();
        await m.goto(`${srv.base()}/c/${general}`);
        const mstack = m.getByTestId("member-stack");
        await expect(mstack).toBeVisible();
        await axeClean(m, "member room");
        expect(await overflow(m)).toBeLessThanOrEqual(0);
        await mstack.focus();
        await m.keyboard.press("Enter");
        const adds = m.getByTestId("manager-add-agent");
        await expect(adds).toHaveCount(2);
        await axeClean(m, "manager add");
        expect(await overflow(m)).toBeLessThanOrEqual(0);
        await adds.first().focus();
        const second = await adds.nth(1).getAttribute("data-agent");
        await m.keyboard.press("Enter");
        await expect(adds).toHaveCount(1);
        await expect.poll(() => m.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.agent)).toBe(second);
        await m.keyboard.press("Enter");
        await expect(m.getByTestId("manager-add")).toHaveCount(0);
        await expect.poll(() => focused(m)).toBe("member-stack");
        await expect(m.getByTestId("member-menu")).toHaveAttribute("open", ""); // the list stays open, now showing both
        await axeClean(m, "member list after adds");
        expect(await overflow(m)).toBeLessThanOrEqual(0);
        await m.keyboard.press("Escape");
        await expect(m.getByTestId("member-menu")).not.toHaveAttribute("open", "");
        expect(await focused(m)).toBe("member-stack");
      } finally { await mctx.close(); }
    });
  }
});
