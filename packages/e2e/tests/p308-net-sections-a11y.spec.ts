import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #308 [automapal-orcie-fe-2]: Settings → Connections (Tailscale, home network) and Settings → System (Docker VM) by keyboard, at
// 1280 and 390, in English and 简体中文, on route mocks (the e2e server has no Tailscale, LAN listener or Colima VM): axe-clean
// (when ORCIE_AXE names an axe.min.js) while loading and loaded, a status while each loads, the VM steppers keep focus at
// their cap, the resize confirm is an alertdialog that takes focus to Cancel, Escape closes it back to Resize, Restart and
// resize sends once and focus lands on the restarting line, and nothing scrolls sideways. Nothing on the machine changes.
test.use({ bypassCSP: true, reducedMotion: "reduce" });
const AXE = process.env.ORCIE_AXE && existsSync(process.env.ORCIE_AXE) ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
async function axeClean(page: Page, label: string) {
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (d: Document, o: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
    const r = await w.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  });
  expect(v, label).toEqual([]);
}
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const description = (page: Page, testId: string) => page.getByTestId(testId).evaluate((el) => (el.getAttribute("aria-describedby") ?? "")
  .split(/\s+/).filter(Boolean).map((id) => document.getElementById(id)?.textContent ?? `#${id} missing`).join(" "));

/** Signs in (in zh-CN when asked) and answers GET /api/session with the given features on. */
async function setup(page: Page, zh: boolean, features: Record<string, boolean>) {
  await signInAsOwner(page.request);
  if (zh) await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
  await page.route("**/api/session", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const res = await route.fetch();
    const body = await res.json() as { features?: object };
    await route.fulfill({ response: res, json: { ...body, features: { ...(body.features ?? {}), ...features } } });
  });
}
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((r) => { open = r; });
  return { opened, open };
}

const vmStatus = (vm: { cpus: number; memGiB: number; diskGiB: number }, state: "ok" | "restarting" = "ok") => ({
  runtime: "colima", state, warnings: [], diskFreeGiB: 120,
  detail: {
    host: { cpus: 10, memGiB: 32 },
    vm: { ...vm, memUsedGiB: 3.2, diskUsedGiB: 41 },
    defaults: { cpus: 4, memGiB: 8, diskGiB: 100 },
    recommendedMax: { cpus: 8, memGiB: 24, diskGiB: 400 },
    agentsCeiling: { cpus: 6, memGiB: 12 },
    alsoStops: [{ kind: "orcie-stack", name: "acceptance", count: 2 }, { kind: "container", name: "postgres-dev" }],
  },
});

for (const [w, h] of [[1280, 800], [390, 844]] as const) for (const zh of [false, true]) {
  const at = `at ${w}${zh ? " in 简体中文" : ""}`;

  test(`Tailscale and home network on Connections ${at}`, async ({ page }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: w, height: h });
    await setup(page, zh, { tailscale: true, lan: true });
    const g = gate();
    await page.route("**/api/tailscale", async (route) => { await g.opened; await route.fulfill({ json: { on: true, name: "orcie-box.tail1234.ts.net", port: 7920, funnel: true, statusUnknown: false, pointsHere: false } }); });
    await page.route("**/api/lan", async (route) => { await g.opened; await route.fulfill({ json: { on: true, port: 7900, addresses: ["http://192.168.1.20:7900"], names: ["orcie-box.local"], skipped: [], dropped: 0 } }); });
    await page.route("**/api/doctor", (route) => route.fulfill({ json: { checks: [{ id: "lan-https", code: "lan-https.not_linked", name: "Home network HTTPS", level: "warn", detail: "needs this server linked to the Automapal cloud; the plain http link works meanwhile", fix: "Run `sudo orcie connect` on the server." }] } }));
    await page.goto("/settings/connections");
    const loading = zh ? "正在加载…" : "Loading…";
    for (const id of ["tailscale-loading", "lan-loading"]) {
      await expect(page.getByTestId(id)).toHaveAttribute("role", "status");
      await expect(page.getByTestId(id)).toHaveText(loading);
    }
    await expect(page.getByRole("region", { name: "Tailscale" })).toBeVisible();
    await expect(page.getByRole("region", { name: zh ? "家庭网络" : "Home network" })).toBeVisible();
    await axeClean(page, "loading");
    g.open();
    await expect(page.getByTestId("tailscale-name")).toBeVisible();
    await expect(page.getByTestId("lan-https")).toBeVisible();
    for (const id of ["tailscale-loading", "lan-loading"]) await expect(page.getByTestId(id)).toHaveCount(0);
    expect(await overflow(page)).toBe(0);
    await axeClean(page, "loaded");
  });

  test(`Docker VM on System by keyboard ${at}`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: w, height: h });
    await setup(page, zh, { vm: true });
    let size = { cpus: 4, memGiB: 8, diskGiB: 100 };
    let polls = 0;
    const sent: unknown[] = [];
    const first = gate();
    const put = gate();
    await page.route("**/api/system/vm", async (route) => {
      if (route.request().method() === "PUT") {
        const b = route.request().postDataJSON() as { cpus: number; memGiB: number; diskGiB: number };
        sent.push(b);
        await put.opened;
        size = { cpus: b.cpus, memGiB: b.memGiB, diskGiB: b.diskGiB };
        polls = 0;
        return route.fulfill({ status: 202, json: { restartAt: new Date().toISOString(), alsoStops: vmStatus(size).detail.alsoStops } });
      }
      await first.opened;
      polls++;
      return route.fulfill({ json: vmStatus(size, sent.length > 0 && polls === 1 ? "restarting" : "ok") });
    });
    await page.goto("/settings/system");
    await expect(page.getByTestId("vm-loading")).toHaveAttribute("role", "status");
    await axeClean(page, "loading");
    first.open();
    const sec = page.getByRole("region", { name: zh ? "Docker 虚拟机" : "Docker VM" });
    await expect(sec.getByTestId("vm-facts")).toBeVisible();
    await expect(page.getByTestId("vm-loading")).toHaveCount(0);
    expect(await overflow(page)).toBe(0);
    await axeClean(page, "loaded");

    // The steppers are named groups described by their cap; + keeps focus at the cap.
    await expect(sec.getByTestId("vm-cpus")).toHaveAttribute("role", "group");
    expect(await description(page, "vm-cpus")).toContain("8");
    await sec.getByTestId("vm-cpus-more").focus();
    for (let i = 0; i < 5; i++) await page.keyboard.press("Enter");
    await expect(sec.getByTestId("vm-cpus-value")).toHaveText("8");
    await expect(sec.getByTestId("vm-cpus-more")).toHaveAttribute("aria-disabled", "true");
    await expect(sec.getByTestId("vm-cpus-more")).toBeFocused();

    // Open the confirm by keyboard: an alertdialog, focus on Cancel; Escape closes it back to Resize.
    await sec.getByTestId("vm-resize").focus();
    await page.keyboard.press("Enter");
    const dlg = sec.getByRole("alertdialog", { name: zh ? "调整大小…" : "Resize…" });
    await expect(dlg).toBeVisible();
    expect(await description(page, "vm-confirm")).toContain("postgres-dev");
    await expect(sec.getByTestId("vm-resize-cancel")).toBeFocused();
    expect(await overflow(page)).toBe(0);
    await axeClean(page, "confirm");
    await page.keyboard.press("Escape");
    await expect(dlg).toHaveCount(0);
    await expect(sec.getByTestId("vm-resize")).toBeFocused();

    // Again, and Restart and resize: sends once while busy, Escape waits, focus lands on the restarting line after.
    await page.keyboard.press("Enter");
    await expect(sec.getByTestId("vm-resize-cancel")).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(sec.getByTestId("vm-resize-now")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(sec.getByTestId("vm-resize-now")).toHaveAttribute("aria-disabled", "true");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Escape");
    await expect(dlg).toBeVisible();
    await expect(sec.getByTestId("vm-resize-now")).toBeFocused();
    await axeClean(page, "busy");
    put.open();
    await expect(dlg).toHaveCount(0);
    await expect(sec.getByTestId("vm-restarting")).toBeFocused();
    expect(sent).toEqual([{ cpus: 8, memGiB: 8, diskGiB: 100, confirm: true }]);
    await expect(sec.getByTestId("vm-note")).toHaveAttribute("role", "status", { timeout: 20_000 });
    expect(await overflow(page)).toBe(0);
    await axeClean(page, "done");
  });
}
