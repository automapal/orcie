// #195 a11y pass [automapal-orcie-fe]: the live browser view (help notice, floating and expanded view, downloads). After every
// action, Escape included, keyboard focus lands on what is shown then (never <body>); a busy button stays focused; nothing
// scrolls sideways; at 1280 and 390, in en and zh-CN. The repo has no axe-core: if ORCIE_AXE names an axe.min.js file, each
// step is also checked with axe (WCAG 2.2 AA plus best practice) and must have no violations.
import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

test.use({ bypassCSP: true });
const AXE = process.env.ORCIE_AXE && existsSync(process.env.ORCIE_AXE) ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
async function axe(page: Page): Promise<string[]> {
  if (!AXE) return [];
  await page.addScriptTag({ content: AXE });
  return page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
    const r = await w.axe.run({ exclude: [['[data-testid="open-needs"]']] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  });
}
const focused = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.testid ?? document.activeElement?.tagName.toLowerCase());
const sideways = (page: Page) => page.evaluate(() => {
  const head = document.querySelector<HTMLElement>('[data-testid="browser-head"]');
  return Math.max(document.documentElement.scrollWidth - document.documentElement.clientWidth, head ? head.scrollWidth - head.clientWidth : 0);
});
const srv = ownServer("a11y-195-browser-view");
const T0 = "2026-12-05T10:00:00.000Z";
const slow = () => new Promise((ok) => setTimeout(ok, 300));

test.describe("#195 browser view a11y", () => {
  test.describe.configure({ mode: "serial" });
  test.beforeAll(async () => { await srv.setup(); });
  test.afterAll(async () => { await srv.teardown(); });
  for (const [width, height] of [[1280, 800], [390, 844]] as const) for (const locale of ["en", "zh-CN"] as const) {
    test(`${width} ${locale}: focus after each action, Escape, axe`, async ({ page }) => {
      const { request, csrf, cookies } = await srv.owner();
      const mk = async (name: string) => (await request.post("/api/agents", { data: { name, providerId: "fake" }, headers: { [CSRF]: csrf } })).json();
      const asker = await mk(`Ask${Math.random().toString(36).slice(2, 7)}`);
      const other = await mk(`Oth${Math.random().toString(36).slice(2, 7)}`);
      await request.patch(`/api/agents/${asker.id}`, { data: { web: true }, headers: { [CSRF]: csrf } });
      await request.patch(`/api/agents/${asker.id}`, { data: { browser: true }, headers: { [CSRF]: csrf } });
      await page.context().addCookies(cookies);
      await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), locale);
      const id = asker.id as string;
      // The browser itself is mocked (no Chromium here): the view, its actions (each held 300ms, so the busy state shows) and downloads.
      await page.route("**/api/session", async (route) => { const res = await route.fetch(); const body = await res.json(); await route.fulfill({ response: res, json: { ...body, features: { ...(body.features ?? {}), browser: true } } }); });
      await page.route("**/api/agents", async (route) => {
        if (route.request().method() !== "GET") return route.fallback();
        const res = await route.fetch(); const body = (await res.json()) as { agents: Array<{ id: string }> };
        await route.fulfill({ response: res, json: { ...body, agents: body.agents.map((a) => (a.id === id ? { ...a, browserStatus: "running" } : a)) } });
      });
      let held = false, help = true, n = 0;
      const view = () => ({ agentId: id, running: true, active: true, holder: held ? "owner" : "agent", since: new Date(Date.parse(T0) + (n++) * 1000).toISOString(), helpPending: help && !held, helpReason: "Sign me in", session: 1, host: "login.example", title: "Sign in" });
      const files = [{ name: "report.pdf", size: 2_621_440, savedAt: T0 }];
      await page.route(`**/api/agents/${id}/browser`, (r) => r.fulfill({ json: view() }));
      await page.route(`**/api/agents/${id}/browser/take`, async (r) => { await slow(); held = true; return r.fulfill({ json: view() }); });
      await page.route(`**/api/agents/${id}/browser/release`, async (r) => { await slow(); held = false; help = false; return r.fulfill({ json: view() }); });
      await page.route(`**/api/agents/${id}/browser/restart`, async (r) => { await slow(); return r.fulfill({ json: view() }); });
      await page.route(`**/api/agents/${id}/browser/type`, async (r) => { await slow(); return r.fulfill({ json: { ok: true } }); });
      await page.route(`**/api/agents/${id}/browser/downloads`, (r) => r.fulfill({ json: { files, maxMb: 100 } }));
      await page.route(`**/api/agents/${id}/browser/downloads/clear`, async (r) => { await slow(); files.length = 0; return r.fulfill({ json: { ok: true } }); });
      await page.route("**/api/browser/download-cap", async (r) => { await slow(); return r.fulfill({ json: { maxMb: 50, limitMb: 10240 } }); });
      await page.route(`**/api/agents/${id}/browser/live`, (r) => r.abort());
      await page.route(`**/api/agents/${id}/browser/screenshot*`, (r) => r.fulfill({ status: 404, body: "" }));
      await page.setViewportSize({ width, height });

      const press = async (tid: string, key = "Enter") => { await page.getByTestId(tid).focus(); await page.keyboard.press(key); };
      const at = async (tid: string) => { await expect.poll(() => focused(page), { message: `focus on ${tid}` }).toBe(tid); };
      const check = async (label: string) => { expect(await sideways(page), `${label}: sideways`).toBeLessThanOrEqual(0); expect(await axe(page), `${label}: axe`).toEqual([]); };

      await page.goto(`${srv.base()}/c/${other.dmId}`);
      await expect(page.getByTestId(`browser-help-ask-${id}`)).toBeVisible();
      // The visible text is part of the accessible name (label-content-name-mismatch).
      const open = page.getByTestId(`browser-help-open-${id}`);
      expect(await open.getAttribute("aria-label")).toContain((await open.textContent())!.trim());
      await check("notice");

      await press(`browser-help-open-${id}`);
      await expect(page.getByTestId("browser-panel")).toBeVisible();
      await at("browser-take");
      await check("view");

      // Restart: ask, Escape, ask, Cancel, ask, restart (busy keeps focus), done.
      await press("browser-restart-ask"); await at("browser-restart-now"); await check("restart ask");
      await page.keyboard.press("Escape"); await at("browser-restart-ask");
      await expect(page.getByTestId("browser-restart-now")).toHaveCount(0);
      await press("browser-restart-ask"); await press("browser-restart-cancel"); await at("browser-restart-ask");
      await press("browser-restart-ask"); await press("browser-restart-now");
      await expect(page.getByTestId("browser-restart-now")).toHaveAttribute("aria-disabled", "true");
      expect(await focused(page)).toBe("browser-restart-now");
      await at("browser-restart-ask");

      // Take -> typing field; Type -> stays in the field; Hand back -> Take.
      await press("browser-take");
      expect(await focused(page)).toBe("browser-take");
      await at("browser-type-text"); await check("held");
      await page.keyboard.type("hello"); await press("browser-type-send");
      await at("browser-type-text");
      await press("browser-release"); await at("browser-take"); await check("handed back");

      // Expanded: Escape shrinks it and focus stays on Expand.
      await press("browser-expand");
      await expect(page.getByTestId("browser-expand")).toHaveAccessibleName(locale === "en" ? "Shrink the browser view" : "缩小浏览器画面");
      await check("expanded");
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("browser-expand")).toHaveAccessibleName(locale === "en" ? "Expand the browser view" : "放大浏览器画面");
      await at("browser-expand");
      await press("browser-expand");

      // Downloads: Clear asks, Escape closes the question only, Clear now -> the cap field; cap Save keeps focus.
      await press("downloads-clear"); await at("downloads-clear-now"); await check("clear ask");
      await page.keyboard.press("Escape"); await at("downloads-clear");
      await expect(page.getByTestId("browser-expand")).toHaveAccessibleName(locale === "en" ? "Shrink the browser view" : "缩小浏览器画面");
      await press("downloads-clear"); await press("downloads-clear-now");
      await at("downloads-cap"); await check("cleared");
      await page.getByTestId("downloads-cap").fill("50"); await press("downloads-cap-save");
      await expect(page.getByTestId("downloads-cap")).toHaveValue("50");
      await at("downloads-cap-save");

      // Close -> this agent's browser button in the top bar.
      await press("browser-close");
      await expect(page.getByTestId("browser-panel")).toHaveCount(0);
      await at("browser-open");
      expect(await page.evaluate(() => (document.activeElement as HTMLElement).dataset.id)).toBe(id);
      await check("closed");
    });
  }
});
