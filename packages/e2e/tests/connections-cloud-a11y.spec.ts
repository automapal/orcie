import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #232 [automapal-orcie-fe-4]: Settings → Connections, the Automapal cloud part (#287 covered pairing and sharing), at 1280 and
// 390, in English and 简体中文: each cloud step passes axe, nothing scrolls sideways, the name box's problem is tied to it, and
// focus lands where the next step starts. /api/cloud is mocked, so every state shows without a real cloud.
// If ORCIE_AXE names an axe.min.js file, each step is checked with axe (WCAG 2.2 AA plus best practice) and must have 0 violations.
test.use({ bypassCSP: true });
const AXE = process.env.ORCIE_AXE && existsSync(process.env.ORCIE_AXE) ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
async function axeClean(page: Page, label: string) {
  if (!AXE) return;
  // A button that just turned primary fades its background for .12s; check the colours it settles on, not one mid-fade.
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => undefined))));
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
    // The sidebar's Needs button (label-content-name-mismatch in English) is fixed by #919, not here.
    const r = await w.axe.run({ exclude: [['[data-testid="open-needs"]']] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  });
  expect(v, label).toEqual([]);
}
const focused = (page: Page) => page.evaluate(() => { const e = document.activeElement as HTMLElement | null; return e?.dataset.testid ?? e?.tagName.toLowerCase(); });
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

const DOMAIN = "user.orcie.automapal.com";
const NAME = "brave-otter-42-with-a-long-tail";
const later = new Date(Date.now() + 60 * 86400_000).toISOString();
type Cloud = Record<string, unknown>;
const START: Cloud = { offered: true, registered: false, signInReady: false, nameDomain: DOMAIN };
async function mock(page: Page, cloud: { s: Cloud }) {
  await page.route(/\/api\/cloud(\?|$)/, (r) => {
    if (r.request().method() === "DELETE") { cloud.s = { ...START }; return r.fulfill({ json: { cloud: "deleted" } }); }
    return r.fulfill({ json: cloud.s });
  });
  await page.route(/\/api\/cloud\/register(\?|$)/, (r) => {
    cloud.s = { ...START, approveUrl: "https://orcie.automapal.com/approve/abc", keyPrefix: "UTJtsqwKab12cd34" };
    return r.fulfill({ json: { approveUrl: cloud.s.approveUrl } });
  });
  await page.route(/\/api\/cloud\/name(\?|$)/, (r) => r.fulfill({ json: { name: { state: "refused" }, code: "name_taken" } }));
  await page.route(/\/api\/cloud\/access(\?|$)/, (r) => {
    const on = (r.request().postDataJSON() as { on?: boolean }).on === true;
    cloud.s = { ...cloud.s, cloudAccess: on };
    return r.fulfill({ json: { access: on } });
  });
  await page.route(/\/api\/connect\/name\?/, (r) => {
    const name = new URL(r.request().url()).searchParams.get("name");
    return r.fulfill({ json: { name, available: name !== "taken-name" , ...(name === "taken-name" ? { reason: "taken" } : {}) } });
  });
}
const connected = (extra: Cloud = {}): Cloud => ({ ...START, registered: true, signInReady: true, nameState: "active", name: NAME,
  address: `https://${NAME}.${DOMAIN}`, tunnel: "on", cloudAccess: true,
  cert: { state: "active", notAfter: later, fingerprint: "0a1b2c3d4e5f6a7b".repeat(4) }, ...extra });

for (const [w, h] of [[1280, 800], [390, 844]] as const) for (const zh of [false, true]) {
  const at = `${w}${zh ? " zh-CN" : ""}`;
  test(`#232 Settings → Connections, the Automapal cloud by keyboard, ${at}`, async ({ page }) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width: w, height: h });
    if (zh) await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
    const cloud = { s: { ...START } as Cloud };
    await mock(page, cloud);
    const open = async (s: Cloud) => { cloud.s = s; await page.goto("/settings/connections"); await expect(page.getByTestId("cloud-section")).toBeVisible(); };
    const step = async (label: string) => { await axeClean(page, `${at} ${label}`); expect(await overflow(page), `${at} ${label}`).toBeLessThanOrEqual(0); };

    // Connect: the whole Connections section, then Connect moves focus to the approve link.
    await open({ ...START });
    await step("connect");
    await page.getByTestId("cloud-connect").focus(); await page.keyboard.press("Enter");
    await expect(page.getByTestId("cloud-waiting")).toBeVisible();
    await expect.poll(() => focused(page)).toBe("cloud-approve");
    await step("waiting");

    // Linked, no name yet: a bad name is tied to its box; a refused claim leaves focus on the box with the reason in an alert.
    await open({ ...START, registered: true, signInReady: false, nameState: "none" });
    await expect(page.getByTestId("cloud-name-pick")).toBeVisible();
    await step("name pick");
    const box = page.getByTestId("cloud-name");
    await box.fill("a");
    await expect(box).toHaveAttribute("aria-invalid", "true");
    await expect(box).toHaveAccessibleDescription(await page.getByTestId("cloud-name-hint").innerText());
    await step("name bad");
    await box.fill("taken-name");
    await expect(box).toHaveAttribute("aria-invalid", "true");
    await box.fill("my-orcie-name");
    await expect(box).not.toHaveAttribute("aria-invalid", "true");
    await expect(box).toHaveAccessibleDescription(await page.getByTestId("cloud-name-hint").innerText());
    await page.getByTestId("cloud-name-claim").focus(); await page.keyboard.press("Enter");
    await expect(page.getByTestId("cloud-error")).toBeVisible();
    await expect.poll(() => focused(page)).toBe("cloud-name");
    await step("name refused");

    // Connected: Hide/Show keeps focus on itself; Disconnect… asks, Cancel goes back, Disconnect lands on the heading.
    await open(connected());
    await expect(page.getByTestId("cloud-address-block")).toBeVisible();
    await step("connected");
    await page.getByTestId("cloud-access").focus(); await page.keyboard.press("Enter");
    await expect(page.getByTestId("cloud-access-row")).toHaveAttribute("data-state", "hidden");
    await expect.poll(() => focused(page)).toBe("cloud-access");
    await step("hidden");
    await page.getByTestId("cloud-disconnect").focus(); await page.keyboard.press("Enter");
    await expect(page.getByTestId("cloud-disconnect-confirm")).toBeVisible();
    await expect.poll(() => focused(page)).toBe("cloud-disconnect-cancel");
    await step("disconnect confirm");
    await page.keyboard.press("Enter");
    await expect.poll(() => focused(page)).toBe("cloud-disconnect");
    await page.keyboard.press("Enter");
    await page.getByTestId("cloud-disconnect-yes").focus(); await page.keyboard.press("Enter");
    await expect(page.getByTestId("cloud-disconnected")).toBeVisible();
    await expect.poll(() => focused(page)).toBe("cloud-heading");
    await step("disconnected");

    // A rename waiting at the cloud, a tunnel that failed, and a disconnect the cloud hasn't confirmed.
    await open(connected({ nameState: "pending", pendingName: "new-name-77", nameApproveUrl: "https://orcie.automapal.com/approve/n1", keyPrefix: "UTJtsqwK", tunnel: "error", tunnelError: "relay refused the connection" }));
    await expect(page.getByTestId("cloud-rename-waiting")).toBeVisible();
    await step("rename waiting");
    await open({ ...START, disconnectPending: true, disconnectReason: "cloud_unreachable" });
    await expect(page.getByTestId("cloud-disconnect-pending")).toBeVisible();
    await step("disconnect pending");
  });
}
