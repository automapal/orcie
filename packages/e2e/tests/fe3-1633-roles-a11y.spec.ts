import { expect, test, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #1633 (D1632 §5 slice 6) [automapal-orcie-fe-3]: Settings → People → Roles and the shell's permission gates, in a browser.
// The section offers each role's ceiling from GET /api/roles; this owner hasn't set up the second step, so a save is refused
// and the section says why. A session whose `perms` lack an area hides its menus and settings; the owner's (every key)
// shows them all. axe runs when ORCIE_AXE points at axe.min.js.

const LANGS = [["en", "Roles", "Saving roles needs two-step sign-in set up and passed. Set it up under Two-step sign-in, then try again."], ["zh-CN", "角色", "保存角色需要先设置并通过双重验证。请在“双重验证”中设置，然后再试一次。"]] as const;
const SIZES = [[1280, 800], [390, 844]] as const;
const setLang = (page: Page, lang: string) => page.addInitScript((l) => { try { localStorage.setItem("orcie.locale", l); } catch { /* none */ } }, lang);
const noSideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

async function axe(page: Page, include: string): Promise<string[]> {
  const path = process.env.ORCIE_AXE ?? process.env.ORCIE_AXE_JS;
  if (!path) return [];
  await page.route("**/__axe1633.js", (route) => route.fulfill({ path, contentType: "text/javascript" }));
  await page.addScriptTag({ url: "/__axe1633.js" });
  return page.evaluate(async (sel) => {
    const w = window as unknown as { axe: { run: (ctx: unknown, opts: unknown) => Promise<{ violations: Array<{ id: string; nodes: Array<{ target: string[] }> }> }> } };
    const r = await w.axe.run({ include: [sel] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`);
  }, include);
}

/** Replaces `perms` in GET /api/session, as for a role the owner narrowed. */
async function withPerms(page: Page, perms: string[]) {
  await page.route("**/api/session", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const res = await route.fetch();
    const body = await res.json() as Record<string, unknown>;
    return route.fulfill({ response: res, json: { ...body, perms } });
  });
}

for (const [lang, title, needs2fa] of LANGS) {
  for (const [w, h] of SIZES) {
    test(`#1633 People → Roles offers each role's ceiling, and a save without the second step says why, at ${w} (${lang})`, async ({ page }) => {
      await signInAsOwner(page.request);
      await page.setViewportSize({ width: w, height: h });
      await setLang(page, lang);
      await page.goto("/people");
      const roles = page.getByTestId("people-roles");
      await expect(roles).toBeVisible();
      await expect(roles.getByRole("heading", { level: 2 })).toHaveText(title);
      for (const role of ["member", "viewer"]) {
        await expect(page.getByTestId(`roles-role-${role}`)).toBeVisible();
        await expect(page.getByTestId(`roles-save-${role}`)).toHaveAttribute("aria-disabled", "true");
      }
      // Only keys up to the server's ceiling are offered; owner-only keys never are.
      await expect(page.getByTestId("roles-perm-viewer-rooms.read")).toBeChecked();
      await expect(page.getByTestId("roles-perm-viewer-rooms.post")).toHaveCount(0);
      for (const k of ["settings.", "people.", "vault.", "audit."]) await expect(page.locator(`[data-testid^='roles-perm-'][data-testid*='${k}']`)).toHaveCount(0);
      await page.getByTestId("roles-perm-member-agents.manage").click();
      await expect(page.getByTestId("roles-perm-member-agents.manage")).not.toBeChecked();
      await expect(page.getByTestId("roles-save-member")).toHaveAttribute("aria-disabled", "false");
      await page.getByTestId("roles-save-member").focus();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("alert").filter({ hasText: needs2fa })).toBeVisible();
      await expect(page.getByTestId("roles-status")).toHaveText("");
      expect(await noSideways(page)).toBe(true);
      expect(await axe(page, "[data-testid='people-roles']")).toEqual([]);
    });
  }
}

test("#1633 a session with perms hides the menus and settings it lacks", async ({ page }) => {
  await signInAsOwner(page.request);
  await page.setViewportSize({ width: 1280, height: 800 });
  await withPerms(page, ["rooms.read", "rooms.post", "agents.view"]);
  await page.goto("/settings");
  await expect(page.getByTestId("settings-nav-account")).toBeVisible();
  for (const id of ["settings-nav-connectors", "settings-nav-skills", "settings-nav-usage"]) await expect(page.getByTestId(id)).toHaveCount(0);
  await expect(page.getByTestId("open-org")).toBeVisible();
  for (const id of ["open-people", "open-audit", "open-passwords"]) await expect(page.getByTestId(id)).toHaveCount(0);
  expect(await axe(page, "body")).toEqual([]);
});

test("#1633 the owner's session (every key) shows every area", async ({ page }) => {
  await signInAsOwner(page.request);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/settings");
  for (const id of ["settings-nav-connectors", "settings-nav-skills", "settings-nav-usage", "open-people", "open-audit"]) await expect(page.getByTestId(id)).toBeVisible();
});
