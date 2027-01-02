import { expect, test, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #1633 (D1632 §5 slice 6) [automapal-orcie-fe-3]: the shell's permission gates, in a browser. A session whose `perms` lack
// an area hides its menus and settings; the owner's (every key) shows them all. Q200 (D3667) took People's Roles & policies
// section out [automapal-orcie-fe-3]. axe runs when ORCIE_AXE points at axe.min.js.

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
