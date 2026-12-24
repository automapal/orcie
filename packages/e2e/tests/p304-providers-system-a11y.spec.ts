import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #304 [automapal-orcie-fe-2]: Settings → AI providers and System (health check, Docker VM) by keyboard, at 1280 and 390, in
// English and 简体中文: each confirm opens with focus on Cancel, Escape closes it with focus back on its opener, the busy button
// keeps focus while the request runs, focus lands on the note after, and nothing scrolls sideways. The provider, account,
// doctor and VM routes are answered here (the e2e server has no signed-in provider and no Colima VM), with a short wait so the
// busy state can be seen; nothing on the machine changes. If ORCIE_AXE names an axe.min.js file, each step must also have 0
// axe violations (WCAG 2.2 AA plus best practice).
test.use({ bypassCSP: true });
const AXE = process.env.ORCIE_AXE && existsSync(process.env.ORCIE_AXE) ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
async function axeClean(page: Page, label: string) {
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
    // The sidebar's Needs button is #919's, not this section's.
    const r = await w.axe.run({ exclude: [['[data-testid="open-needs"]']] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  });
  expect(v, label).toEqual([]);
}
const sideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const wait = () => new Promise((res) => setTimeout(res, 600));
const A = "a".repeat(32);
const B = "b".repeat(32);

async function mockProviders(page: Page) {
  const state = { signedIn: true, accounts: [A, B], deletes: 0 };
  const account = (id: string) => ({ id, providerId: "claude", label: id === A ? "Default" : "Work", signedIn: true, kind: "oauth", addedAt: "2026-12-20T00:00:00Z" });
  await page.route(/\/api\/providers(\?|$)/, (r) => r.request().method() !== "GET" ? r.fallback()
    : r.fulfill({ json: { providers: [{ id: "claude", label: "Claude", signedIn: state.signedIn }] } }));
  await page.route(/\/api\/providers\/claude\/accounts(\?|$)/, (r) => r.request().method() !== "GET" ? r.fallback()
    : r.fulfill({ json: { accounts: state.signedIn ? state.accounts.map(account) : [] } }));
  await page.route(/\/api\/providers\/claude\/accounts\/[^/?]+$/, async (r) => {
    if (r.request().method() !== "DELETE") return r.fallback();
    state.deletes++;
    await wait();
    const id = new URL(r.request().url()).pathname.split("/").pop()!;
    state.accounts = state.accounts.filter((x) => x !== id);
    return r.fulfill({ status: 204 });
  });
  await page.route(/\/api\/providers\/claude$/, async (r) => {
    if (r.request().method() !== "DELETE") return r.fallback();
    state.deletes++;
    await wait();
    state.signedIn = false;
    return r.fulfill({ status: 204 });
  });
  return state;
}

const vm = (cpus: number) => ({
  runtime: "colima", state: "ok", warnings: [], diskFreeGiB: 40,
  detail: {
    host: { cpus: 10, memGiB: 32 },
    vm: { cpus, memGiB: 8, diskGiB: 100, memUsedGiB: 3.2, diskUsedGiB: 41 },
    defaults: { cpus: 4, memGiB: 8, diskGiB: 100 },
    recommendedMax: { cpus: 8, memGiB: 24, diskGiB: 400 },
    agentsCeiling: { cpus: 6, memGiB: 12 },
    alsoStops: [{ kind: "container", name: "postgres-dev" }],
  },
});

async function mockSystem(page: Page) {
  const state = { puts: 0, restarts: 0 };
  await page.route("**/api/session", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const res = await route.fetch();
    const body = await res.json() as { features?: object };
    await route.fulfill({ response: res, json: { ...body, features: { ...(body.features ?? {}), vm: true } } });
  });
  await page.route("**/api/system/vm", async (r) => {
    if (r.request().method() === "PUT") {
      state.puts++;
      await wait();
      return r.fulfill({ status: 409, json: { code: "no_change" } });
    }
    return r.fulfill({ json: vm(4) });
  });
  await page.route("**/api/doctor", (r) => r.fulfill({ json: { checks: [
    { id: "server", name: "Server", level: "ok", detail: "running" },
    { id: "agents", name: "Agents", level: "warn", detail: "1 agent stopped", fix: "Restart it.", action: "restart-agents", agentIds: ["echo"] },
  ] } }));
  await page.route(/\/api\/agents\/echo\/restart$/, async (r) => { state.restarts++; await wait(); return r.fulfill({ json: {} }); });
  return state;
}

for (const loc of ["en", "zh-CN"] as const) for (const [width, height] of [[1280, 800], [390, 844]] as const) {
  test(`Settings → AI providers by keyboard in ${loc} at ${width}`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.addInitScript((l) => { try { localStorage.setItem("orcie.locale", l); } catch { /* none */ } }, loc);
    await page.setViewportSize({ width, height });
    const state = await mockProviders(page);
    await page.goto("/settings/providers");
    await expect(page.getByTestId(`account-signout-${A}`)).toBeVisible();
    await axeClean(page, "providers");
    expect(await sideways(page), "providers").toBe(0);

    // An account's Sign out: focus on Cancel, Escape back; confirmed, the busy button keeps focus, then the note.
    await page.getByTestId(`account-signout-${A}`).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId(`account-signout-cancel-${A}`), "account confirm: focus on Cancel").toBeFocused();
    await axeClean(page, "account confirm");
    expect(await sideways(page), "account confirm").toBe(0);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId(`account-signout-ask-${A}`)).toHaveCount(0);
    await expect(page.getByTestId(`account-signout-${A}`), "account confirm: Escape back to Sign out").toBeFocused();
    await page.keyboard.press("Enter");
    await page.getByTestId(`account-signout-confirm-${A}`).focus();
    await page.keyboard.press("Enter");
    const busy = page.getByTestId(`account-signout-confirm-${A}`);
    await expect(busy).toHaveAttribute("aria-disabled", "true");
    await expect(busy, "busy Sign out keeps focus").toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("providers-note"), "account sign-out: focus on the note").toBeFocused();
    expect(state.deletes).toBe(1);
    await expect(page.getByTestId(`account-signout-${A}`)).toHaveCount(0);

    // Rename: Escape gives focus back to Rename.
    await page.getByTestId(`account-rename-${B}`).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId(`account-rename-input-${B}`)).toBeFocused();
    await axeClean(page, "rename");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId(`account-rename-${B}`), "rename: Escape back to Rename").toBeFocused();

    // The provider's Sign out: the same, ending on the note.
    await page.getByTestId("provider-signout-claude").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("provider-signout-cancel-claude"), "provider confirm: focus on Cancel").toBeFocused();
    await axeClean(page, "provider confirm");
    expect(await sideways(page), "provider confirm").toBe(0);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("provider-signout-claude"), "provider confirm: Escape back").toBeFocused();
    await page.keyboard.press("Enter");
    await page.getByTestId("provider-signout-confirm-claude").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("provider-signout-confirm-claude")).toHaveAttribute("aria-disabled", "true");
    await page.keyboard.press("Escape"); // busy: the card stays
    await expect(page.getByTestId("provider-signout-ask-claude")).toBeVisible();
    await expect(page.getByTestId("providers-note"), "provider sign-out: focus on the note").toBeFocused();
    expect(state.deletes).toBe(2);
    await axeClean(page, "signed out");
    expect(await sideways(page), "signed out").toBe(0);
  });

  test(`Settings → System by keyboard in ${loc} at ${width}`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.addInitScript((l) => { try { localStorage.setItem("orcie.locale", l); } catch { /* none */ } }, loc);
    await page.setViewportSize({ width, height });
    const state = await mockSystem(page);
    await page.goto("/settings/system");
    await expect(page.getByTestId("vm-facts")).toBeVisible();
    await expect(page.getByTestId("doctor-action")).toBeVisible();
    await axeClean(page, "system");
    expect(await sideways(page), "system").toBe(0);

    // Doctor's Restart: busy keeps focus and acts once, then the note.
    await page.getByTestId("doctor-action").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("doctor-action")).toHaveAttribute("aria-disabled", "true");
    await expect(page.getByTestId("doctor-action"), "busy Restart keeps focus").toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("doctor-note"), "restart: focus on the note").toBeFocused();
    expect(state.restarts).toBe(1);
    await axeClean(page, "doctor note");

    // Docker VM: Resize opens a dialog with focus on Cancel, Escape back; Resize now stays busy, then the note.
    await page.getByTestId("vm-cpus-more").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("vm-cpus-value")).toContainText("5");
    await page.getByTestId("vm-resize").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("vm-confirm")).toBeVisible();
    await expect(page.getByTestId("vm-resize-cancel"), "VM dialog: focus on Cancel").toBeFocused();
    await axeClean(page, "vm dialog");
    expect(await sideways(page), "vm dialog").toBe(0);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("vm-confirm")).toHaveCount(0);
    await expect(page.getByTestId("vm-resize"), "VM dialog: Escape back to Resize").toBeFocused();
    await page.keyboard.press("Enter");
    await page.getByTestId("vm-resize-now").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("vm-resize-now")).toHaveAttribute("aria-disabled", "true");
    await expect(page.getByTestId("vm-resize-now"), "busy Resize now keeps focus").toBeFocused();
    await page.keyboard.press("Escape"); // busy: the dialog stays
    await expect(page.getByTestId("vm-confirm")).toBeVisible();
    await expect(page.getByTestId("vm-note"), "resize: focus on the note").toBeFocused();
    expect(state.puts).toBe(1);
    await axeClean(page, "vm note");
    expect(await sideways(page), "vm note").toBe(0);
  });
}
