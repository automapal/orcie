import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page, type Route } from "@playwright/test";
import { CSRF, ECHO_DM, signInAsOwner } from "./helpers";

// [automapal-orcie-fe-3] #350 a11y pass on Settings → Skills and the trust mark, at 1280 and 390, light and dark, in English
// and 简体中文. Skills: Try again stays on the page while it loads (aria-disabled, never disabled, focus stays), one status line
// says Loading, the alert is the error alone and describes Try again, and the heading takes focus once it loads. Trust mark:
// once its note shows, the note is the mark's description and no hover title is left. If ORCIE_AXE names an axe.min.js file,
// each state is also checked with axe (WCAG 2.2 AA plus best practice, color-contrast included). Server answers are mocked.
test.use({ bypassCSP: true });
const AXE = process.env.ORCIE_AXE && existsSync(process.env.ORCIE_AXE) ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
async function axeClean(page: Page, label: string) {
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
    // The sidebar's Needs button (label-content-name-mismatch in English) is fixed by #919, not here.
    const r = await w.axe.run({ exclude: [['[data-testid="open-needs"]']] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  });
  expect(v, label).toEqual([]);
}
const focused = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.testid ?? document.activeElement?.tagName.toLowerCase());
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const letters = () => Array.from({ length: 6 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");
const TEXT = {
  en: { loading: "Loading…", failed: "Couldn't read your skills and MCP servers.", skills: "Claude Code skills" },
  "zh-CN": { loading: "正在加载…", failed: "没能读取你的技能和 MCP 服务器。", skills: "Claude Code 技能" },
} as const;

for (const [w, h] of [[1280, 800], [390, 844]] as const) for (const lang of ["en", "zh-CN"] as const) for (const scheme of ["light", "dark"] as const) {
  const at = `${w} ${lang} ${scheme}`;
  test.describe(at, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await page.emulateMedia({ colorScheme: scheme });
      if (lang === "zh-CN") await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
    });

    test(`Settings → Skills: Try again keeps focus while it loads, ${at}`, async ({ page }) => {
      await signInAsOwner(page.request);
      // echo is a container agent on the Claude Code runner, so its skills are read. Each skills read fails until Try again
      // is pressed; after that they are held until the test lets them through.
      await page.route(/\/api\/agents(\?|$)/, async (r) => {
        const res = await r.fetch();
        const body = (await res.json()) as { agents: { id: string; kind: string; providerId: string }[] };
        for (const a of body.agents) if (a.id === "echo") { a.kind = "container"; a.providerId = "claude"; }
        await r.fulfill({ response: res, json: body });
      });
      let hold = false;
      const waiting: Route[] = [];
      const skillsBody = { skills: [{ name: "review", source: { kind: "user" }, description: "Reviews it", files: 1, bytes: 900 }], picked: ["review"], folders: [] };
      await page.route(/\/api\/local\/skills(\?|$)/, (r) => hold ? void waiting.push(r) : r.fulfill({ status: 500, json: { error: "boom" } }));
      await page.route(/\/api\/local\/mcp(\?|$)/, (r) => r.fulfill({ json: { servers: [{ name: "linear", transport: "http", host: "mcp.linear.app", envNames: [], headerNames: [], source: { kind: "user" } }], connectors: [], picked: [] } }));
      await page.goto("/settings/skills");
      const retry = page.getByTestId("skills-settings-retry");
      await expect(retry).toBeVisible({ timeout: 20_000 });
      const alert = page.getByRole("alert").filter({ hasText: TEXT[lang].failed });
      await expect(alert).toHaveText(TEXT[lang].failed);
      await expect(retry).toHaveAccessibleDescription(TEXT[lang].failed);
      const status = page.getByTestId("skills-settings-status");
      await expect(status).toHaveAttribute("role", "status");
      await expect(status).toHaveText("");
      expect(await overflow(page)).toBeLessThanOrEqual(0);
      await axeClean(page, `${at} error`);

      hold = true;
      await retry.focus(); await page.keyboard.press("Enter");
      await expect(retry).toHaveAttribute("aria-disabled", "true");
      await expect(retry).not.toHaveAttribute("disabled"); // Playwright counts aria-disabled as disabled; the native attribute must stay off
      await expect.poll(() => focused(page)).toBe("skills-settings-retry");
      await expect(status).toHaveText(TEXT[lang].loading);
      await expect.poll(() => waiting.length).toBeGreaterThan(0);
      const held = waiting.length;
      await page.keyboard.press("Enter"); // a second press while it loads does nothing
      await axeClean(page, `${at} loading`);
      expect(waiting.length).toBe(held); // no second read started

      for (const r of waiting.splice(0)) await r.fulfill({ json: skillsBody });
      await expect(page.getByRole("list", { name: TEXT[lang].skills })).toBeVisible();
      await expect.poll(() => focused(page)).toBe("skills-settings-heading");
      await expect(status).toHaveText("");
      expect(await overflow(page)).toBeLessThanOrEqual(0);
      await axeClean(page, `${at} list`);
    });

    test(`the trust mark's open note is its description, with no title left, ${at}`, async ({ page }) => {
      const s = await signInAsOwner(page.request);
      const text = `fe3 mark ${letters()}`;
      const r = await page.request.post(`/api/conversations/${ECHO_DM}/messages`, { data: { text, clientMessageId: `fe3sk-${letters()}` }, headers: { [CSRF]: s.csrfToken } });
      expect(r.ok()).toBe(true);
      await expect.poll(async () => {
        const g = await page.request.get(`/api/conversations/${ECHO_DM}/messages`);
        return ((await g.json()) as { messages: { text: string }[] }).messages.some((m) => m.text === `echo: ${text}`);
      }, { timeout: 20_000 }).toBe(true);
      await page.route((u) => u.pathname === `/api/conversations/${ECHO_DM}/messages`, async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        const body = (await (await route.fetch()).json()) as { messages: { text: string }[] };
        return route.fulfill({ json: { ...body, messages: body.messages.map((m) => (m.text === `echo: ${text}` ? { ...m, tainted: true } : m)) } });
      });
      await page.goto(`/c/${ECHO_DM}`);
      const reply = page.getByTestId("message").filter({ hasText: `echo: ${text}` });
      await expect(reply).toBeVisible({ timeout: 20_000 });
      const mark = reply.getByTestId("post-tainted");
      const title = await mark.getAttribute("title");
      expect(title).toBeTruthy();
      await expect(mark).toHaveAccessibleDescription(title!);
      await mark.focus(); await page.keyboard.press("Enter");
      const note = reply.getByTestId("post-tainted-note");
      await expect(note).toBeVisible();
      await expect(mark).not.toHaveAttribute("title");
      await expect(mark).toHaveAttribute("aria-describedby", (await note.getAttribute("id"))!);
      await expect(mark).toHaveAccessibleDescription(title!);
      expect(await overflow(page)).toBeLessThanOrEqual(0);
      await axeClean(page, `${at} mark open`);
      await page.keyboard.press("Enter");
      await expect(note).toHaveCount(0);
      await expect(mark).toHaveAttribute("title", title!);
      await expect(mark).not.toHaveAttribute("aria-describedby");
    });
  });
}
