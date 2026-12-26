// [automapal-orcie-fe-3] Lead #333: the a11y pass on Reminders, the thread panel and the shared-rooms confirm. In English and
// Chinese, at 390 and 1280: axe finds nothing on each (contrast included), nothing scrolls sideways, and focus after each step
// stays on a control or heading of the surface, never the page body.
import { existsSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

const LANGS = ["en", "zh-CN"] as const;
const SIZES = [[390, 844], [1280, 800]] as const;
const setLang = (page: Page, l: string) => page.addInitScript((x) => { try { localStorage.setItem("orcie.locale", x); } catch { /* storage off */ } }, l);
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
// After a close, focus comes back a tick after the surface goes (useReturnFocus's timer), so the "closed" checks poll for it.
const onBody = (page: Page) => page.evaluate(() => document.activeElement === document.body || document.activeElement === null);

/** axe from a same-origin route (the page's CSP refuses other scripts); skipped when ORCIE_AXE_JS isn't there. */
async function axe(page: Page, sel: string): Promise<string[] | undefined> {
  const path = process.env.ORCIE_AXE_JS;
  if (!path || !existsSync(path)) return undefined;
  await page.route("**/__axefe3rt.js", (route) => route.fulfill({ path, contentType: "text/javascript" }));
  if (!(await page.evaluate(() => "axe" in window))) await page.addScriptTag({ url: "/__axefe3rt.js" });
  return page.evaluate(async (s) => {
    const w = window as unknown as { axe: { run: (ctx: unknown, opts: unknown) => Promise<{ violations: Array<{ id: string; nodes: Array<{ target: string[]; failureSummary?: string }> }> }> } };
    const r = await w.axe.run({ include: [[s]] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => `${n.target.join(" ")} (${(n.failureSummary ?? "").replace(/\s+/g, " ").slice(0, 160)})`).join(", ")}`);
  }, sel);
}
async function clean(page: Page, sel: string, where: string) {
  const found = await axe(page, sel);
  if (found) expect(found, `axe ${where}`).toEqual([]);
  expect(await sideways(page), `sideways ${where}`).toBeLessThanOrEqual(0);
}

const soon = () => new Date(Date.now() + 2 * 3600_000).toISOString();
const past = () => new Date(Date.now() - 3600_000).toISOString();
const created = () => new Date(Date.now() - 86_400_000).toISOString();

const srv = ownServer("fe3-reminders-thread-a11y");
test.describe("Reminders, thread and shared-rooms confirm a11y (lead #333)", () => {
  test.describe.configure({ mode: "serial", timeout: 300_000 });
  let agent: { id: string; name: string; dmId: string };
  test.beforeAll(async () => {
    await srv.setup();
    expect((await srv.control("POST", "/api/test/seed-agent", { name: "Rena", providerId: "claude", model: "sonnet" })).status).toBe(201);
    const { request } = await srv.owner();
    agent = ((await (await request.get("/api/agents")).json()) as { agents: { id: string; name: string; dmId: string }[] }).agents.find((a) => a.name === "Rena")!;
  });
  test.afterAll(async () => { await srv.teardown(); });

  for (const lang of LANGS) for (const [w, h] of SIZES) test(`${lang} at ${w}px`, async ({ page }) => {
    const { request, cookies, csrf } = await srv.owner();
    await page.context().addCookies(cookies);
    await setLang(page, lang);
    await page.setViewportSize({ width: w, height: h });

    // Reminders: an overdue promise, an open one, a finished one, and two pending reminders (mocked: what the page shows is
    // under test here; reminders-ui.spec drives the real tools).
    let reminders = [
      { id: "rm_a", agentId: agent.id, note: "check the build", dueAt: soon(), createdAt: created(), state: "pending" },
      { id: "rm_b", agentId: agent.id, note: "call the bank", dueAt: soon(), createdAt: created(), state: "pending" },
      { id: "rm_c", agentId: agent.id, note: "old one", dueAt: past(), createdAt: created(), state: "fired", endedAt: past() },
    ];
    const promises = [
      { id: "pr_a", agentId: agent.id, text: "send the notes", dueAt: past(), createdAt: created(), state: "open", overdue: true },
      { id: "pr_b", agentId: agent.id, text: "tidy the docs", createdAt: created(), state: "open", overdue: false },
      { id: "pr_c", agentId: agent.id, text: "file the report", createdAt: created(), state: "done", endedAt: past(), overdue: false },
    ];
    await page.route("**/api/reminders**", (r) => {
      if (r.request().method() === "DELETE") { const id = r.request().url().split("/").pop(); reminders = reminders.filter((x) => x.id !== id); return r.fulfill({ status: 204 }); }
      return r.fulfill({ json: { reminders } });
    });
    await page.route("**/api/promises**", (r) => r.fulfill({ json: { promises } }));
    await page.goto(`${srv.base()}/reminders`);
    const title = page.getByTestId("reminders-title");
    await expect(title).toBeFocused();
    await page.getByTestId("plans-all").check();
    await expect(page.getByTestId("reminder-row")).toHaveCount(3);
    await clean(page, "[data-testid=reminders-page]", "reminders");
    const row = page.locator('[data-testid="reminder-row"][data-id="rm_b"]');
    await row.getByTestId("reminder-cancel").focus();
    await page.keyboard.press("Enter");
    await expect(row.getByTestId("reminder-cancel-confirm")).toBeFocused();
    await clean(page, "[data-testid=reminders-page]", "reminders asking");
    await page.keyboard.press("Escape");
    await expect(row.getByTestId("reminder-cancel")).toBeFocused();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await expect(row).toHaveCount(0);
    await expect(title).toBeFocused();
    await page.unroute("**/api/reminders**"); await page.unroute("**/api/promises**");

    // Thread: a parent with two replies, the panel opened from the message's own button.
    const post = (data: object) => request.post(`/api/conversations/${agent.dmId}/messages`, { data, headers: { [CSRF]: csrf } });
    const tag = `${lang}${w}`;
    const parent = ((await (await post({ text: `parent ${tag}`, clientMessageId: `fe3p-${tag}` })).json()) as { message: { seq: number } }).message.seq;
    for (const n of [1, 2]) expect((await post({ text: `reply ${n} ${tag}`, clientMessageId: `fe3r${n}-${tag}`, parentSeq: parent })).ok()).toBe(true);
    await page.goto(`${srv.base()}/c/${agent.dmId}`);
    const msg = page.getByTestId("message").filter({ hasText: `parent ${tag}` }).first();
    await msg.hover();
    await msg.getByTestId("open-thread").click();
    const panel = page.getByTestId("thread-panel");
    await expect(page.getByTestId("thread-heading")).toBeFocused();
    await expect(panel.getByTestId("thread-reply")).toHaveCount(2);
    await clean(page, "[data-testid=thread-panel]", "thread");
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect.poll(() => onBody(page), { message: "thread closed" }).toBe(false);

    // The shared-rooms confirm (the 409 mocked as in d119-no-shared-rooms-ui.spec), confirm held so its busy state shows.
    let release: () => void = () => {};
    await page.route(`**/api/agents/${agent.id}`, async (r) => {
      if (r.request().method() !== "PATCH") return r.fallback();
      const b = r.request().postDataJSON() as { confirmLeave?: boolean };
      if (!b.confirmLeave) return r.fulfill({ status: 409, json: { error: "x", code: "agent_in_shared_rooms", rooms: [{ id: "r_design", title: "Design review" }, { id: "r_ops", title: "Ops" }] } });
      await new Promise<void>((res) => { release = res; });
      return r.fulfill({ status: 500, json: { error: "x" } });
    });
    await page.getByTestId("agent-menu").click();
    await page.getByTestId("menu-no-shared-rooms").click();
    const dlg = page.getByTestId("shared-leave-dialog");
    await expect(dlg.getByTestId("shared-leave-cancel")).toBeFocused();
    await clean(page, "[data-testid=shared-leave-dialog]", "confirm");
    await dlg.getByTestId("shared-leave-confirm").focus();
    await page.keyboard.press("Enter");
    await expect(dlg.getByTestId("shared-leave-confirm")).toHaveText(lang === "en" ? `Taking ${agent.name} out…` : `正在让 ${agent.name} 退出…`);
    expect(await onBody(page), "confirm busy").toBe(false);
    await clean(page, "[data-testid=shared-leave-dialog]", "confirm busy");
    release();
    await expect(dlg.getByTestId("shared-leave-error")).toBeVisible();
    expect(await onBody(page), "confirm failed").toBe(false);
    await page.keyboard.press("Escape");
    await expect(dlg).toHaveCount(0);
    await expect.poll(() => onBody(page), { message: "confirm closed" }).toBe(false);
  });
});
