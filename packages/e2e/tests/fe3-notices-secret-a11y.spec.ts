import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page, type Route } from "@playwright/test";
import { ECHO_DM, signInAsOwner } from "./helpers";

// [automapal-orcie-fe-3] a11y pass on the Needs-you security notices, the D119 leave-shared dialog and the DeepSeek key card
// (SecretInput), at 1280 and 390, light and dark, in English and 简体中文. While an answer is on its way the pressed button keeps
// focus (aria-disabled, not disabled); the secret field is described by its hidden-state hint and, once refused, first by the
// error; the dialog is named and described and says it is busy in a status line. If ORCIE_AXE names an axe.min.js file, each
// state is also checked with axe (WCAG 2.2 AA plus best practice, color-contrast included). Server answers are held or mocked.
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
// A route answered only when the test says so.
function held() {
  const waiting: Route[] = [];
  return { take: (r: Route) => { waiting.push(r); }, count: () => waiting.length, release: async (f: (r: Route) => Promise<void>) => { for (const r of waiting.splice(0)) await f(r); } };
}
const TEXT = {
  en: { hint: "Hidden while you type", busy: "Taking echo out…" },
  "zh-CN": { hint: "输入时会隐藏", busy: "正在让 echo 退出…" },
} as const;
const PHONE = "phonesession0000000001";
const AT = "2026-12-22T10:00:00.000Z";

for (const [w, h] of [[1280, 800], [390, 844]] as const) for (const lang of ["en", "zh-CN"] as const) for (const scheme of ["light", "dark"] as const) {
  const at = `${w} ${lang} ${scheme}`;
  test.describe(at, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await page.emulateMedia({ colorScheme: scheme });
      if (lang === "zh-CN") await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
      await signInAsOwner(page.request);
    });

    test(`security notices keep focus while busy, ${at}`, async ({ page }) => {
      const list = [{ id: 11, type: "access.unusual_device", action: "vault_used", device: "Safari on iPhone", deviceId: PHONE, createdAt: AT }];
      await page.route("**/api/notices", (r) => r.request().method() === "GET" ? r.fulfill({ json: { notices: list } }) : r.fallback());
      const dismiss = held();
      await page.route("**/api/notices/*/dismiss", (r) => dismiss.take(r));
      await page.goto("/needs");
      const btn = page.getByTestId("notice-dismiss");
      await expect(btn).toBeVisible({ timeout: 20_000 });
      await axeClean(page, `${at} notice`);
      await btn.focus(); await page.keyboard.press("Enter");
      await expect(btn).toHaveAttribute("aria-disabled", "true");
      await expect(btn).not.toHaveAttribute("disabled"); // Playwright counts aria-disabled as disabled; the native attribute must stay off
      await expect.poll(() => focused(page)).toBe("notice-dismiss");
      await page.keyboard.press("Enter");
      await axeClean(page, `${at} notice busy`);
      expect(dismiss.count()).toBe(1);
      await dismiss.release((r) => r.fulfill({ status: 500, json: { code: "internal" } }));
      await expect(page.getByTestId("notice-error")).toBeVisible();
      await expect(btn).toHaveAttribute("aria-disabled", "false");
      await expect.poll(() => focused(page)).toBe("notice-dismiss");
      await axeClean(page, `${at} notice refused`);
      expect(await overflow(page), at).toBeLessThanOrEqual(0);
    });

    test(`the leave-shared dialog, ${at}`, async ({ page }) => {
      const confirm = held();
      await page.route("**/api/agents/echo", async (r) => {
        if (r.request().method() !== "PATCH") return r.fallback();
        const b = r.request().postDataJSON() as { confirmLeave?: boolean };
        if (!b.confirmLeave) return r.fulfill({ status: 409, json: { error: "x", code: "agent_in_shared_rooms", rooms: [{ id: "r_design", title: "Design review with Beta" }, { id: "r_ops", title: "Ops" }] } });
        confirm.take(r);
      });
      await page.goto(`/c/${ECHO_DM}`);
      await page.getByTestId("agent-menu").click();
      await page.getByTestId("menu-no-shared-rooms").click();
      const dlg = page.getByRole("dialog");
      await expect(dlg).toBeVisible();
      await expect(dlg).toHaveAccessibleName(/\S/);
      await expect(dlg).toHaveAccessibleDescription(/2/);
      await axeClean(page, `${at} dialog`);
      const ok = page.getByTestId("shared-leave-confirm");
      await ok.focus(); await page.keyboard.press("Enter");
      await expect(ok).toHaveAttribute("aria-disabled", "true");
      await expect(page.getByTestId("shared-leave-status")).toHaveText(TEXT[lang].busy);
      await expect.poll(() => focused(page)).toBe("shared-leave-confirm");
      await page.keyboard.press("Escape");
      await expect(dlg).toBeVisible();
      await axeClean(page, `${at} dialog busy`);
      await confirm.release((r) => r.fulfill({ status: 500, json: { code: "internal" } }));
      const err = page.getByTestId("shared-leave-error");
      await expect(err).toBeVisible();
      await expect(ok).toHaveAccessibleDescription((await err.textContent())!.trim());
      await expect.poll(() => focused(page)).toBe("shared-leave-confirm");
      await axeClean(page, `${at} dialog refused`);
      expect(await overflow(page), at).toBeLessThanOrEqual(0);
    });

    test(`the DeepSeek key field, ${at}`, async ({ page }) => {
      await page.route("**/api/providers", (r) => r.fulfill({ json: { providers: [{ id: "claude", signedIn: true }, { id: "deepseek", signedIn: false }] } }));
      const put = held();
      await page.route("**/api/providers/deepseek", (r) => r.request().method() === "PUT" ? put.take(r) : r.fallback());
      await page.goto("/settings/providers");
      await page.getByTestId("deepseek-key-open").click();
      const field = page.getByTestId("deepseek-key");
      await expect(field).toHaveAccessibleDescription(new RegExp(TEXT[lang].hint));
      await field.fill("sk-not-a-real-key-0000000000000000");
      await axeClean(page, `${at} key`);
      await page.getByTestId("deepseek-key-save").click();
      await expect(field).toHaveAttribute("aria-disabled", "true");
      await expect(field).not.toHaveAttribute("disabled");
      await axeClean(page, `${at} key busy`);
      await put.release((r) => r.fulfill({ status: 400, json: { code: "invalid_key" } }));
      const err = page.getByTestId("deepseek-key-error");
      await expect(err).toBeVisible();
      await expect(field).toHaveAccessibleDescription(new RegExp(`${(await err.textContent())!.trim().slice(0, 8).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}.*${TEXT[lang].hint}`));
      await axeClean(page, `${at} key refused`);
      expect(await overflow(page), at).toBeLessThanOrEqual(0);
    });
  });
}
