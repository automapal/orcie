import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// [automapal-orcie-fe-2] a11y pass on Settings → Connections (the Unlink confirm) and Settings → AI providers (the DeepSeek key card and
// the Local model card), at 1280 and 390, in English and 简体中文: each step passes axe, nothing scrolls sideways, Escape closes a
// confirm or a form with focus back on the button that opened it, and a refused field gets focus back. /api/cloud, the provider list
// and the local endpoints are mocked, so every state shows without a real cloud or model server.
// If ORCIE_AXE names an axe.min.js file, each step is checked with axe (WCAG 2.2 AA plus best practice) and must have 0 violations.
test.use({ bypassCSP: true, reducedMotion: "reduce" });
const AXE = process.env.ORCIE_AXE && existsSync(process.env.ORCIE_AXE) ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
async function axeClean(page: Page, label: string) {
  if (!AXE) return;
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
const NAME = "brave-otter-42";
const CLOUD = { offered: true, registered: true, signInReady: true, nameDomain: DOMAIN, nameState: "active", name: NAME, address: `https://${NAME}.${DOMAIN}`, tunnel: "on", cloudAccess: true };
const LAB = { id: "acct_lab", providerId: "local", label: "Lab", signedIn: true, kind: "key", addedAt: "2026-12-20T00:00:00Z",
  baseUrl: "http://10.0.0.5:11434", hasKey: false, models: ["llama"], toolsOk: { llama: true }, lastCheck: "2026-12-21T10:00:00Z" };

async function setup(page: Page, w: number, h: number, zh: boolean) {
  await signInAsOwner(page.request);
  await page.setViewportSize({ width: w, height: h });
  if (zh) await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
}

for (const [w, h] of [[1280, 800], [390, 844]] as const) for (const zh of [false, true]) {
  const at = `${w}${zh ? " zh-CN" : ""}`;
  const step = async (page: Page, label: string) => { await axeClean(page, `${at} ${label}`); expect(await overflow(page), `${at} ${label}`).toBeLessThanOrEqual(0); };

  test(`Settings → Connections: the Unlink confirm is an alertdialog that Escape closes back to Unlink, ${at}`, async ({ page }) => {
    await setup(page, w, h, zh);
    await page.route(/\/api\/cloud(\?|$)/, (r) => r.fulfill({ json: CLOUD }));
    await page.goto("/settings/connections");
    await expect(page.getByTestId("cloud-address-block")).toBeVisible();
    await page.getByTestId("cloud-disconnect").focus(); await page.keyboard.press("Enter");
    const box = page.getByTestId("cloud-disconnect-confirm");
    await expect(box).toHaveAttribute("role", "alertdialog");
    await expect(box).toHaveAccessibleDescription(/\S/);
    await expect.poll(() => focused(page)).toBe("cloud-disconnect-cancel");
    await step(page, "unlink confirm");
    await page.keyboard.press("Escape");
    await expect(box).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("cloud-disconnect");
  });

  test(`Settings → AI providers: DeepSeek key card and Local model card by keyboard, ${at}`, async ({ page }) => {
    await setup(page, w, h, zh);
    let release!: () => void; const listed = new Promise<void>((r) => { release = r; });
    const posted: unknown[] = [];
    await page.route("**/api/providers", (r) => r.request().method() !== "GET" ? r.fallback()
      : r.fulfill({ json: { providers: [{ id: "claude", signedIn: true }, { id: "deepseek", signedIn: false }, { id: "local", signedIn: true }] } }));
    await page.route("**/api/providers/local/accounts**", async (r) => {
      const path = new URL(r.request().url()).pathname;
      if (path !== "/api/providers/local/accounts") return r.fallback();
      if (r.request().method() === "GET") { await listed; return r.fulfill({ json: { accounts: [LAB] } }); }
      if (r.request().method() === "POST") { posted.push(r.request().postDataJSON()); return r.fulfill({ status: 400, json: { error: "local_unreachable", code: "local_unreachable" } }); }
      return r.fallback();
    });
    await page.goto("/settings/providers");

    // Local: the loading line is a status from the start and empties once the list comes.
    const loading = page.getByTestId("local-loading");
    await expect(loading).toHaveAttribute("role", "status");
    await expect(loading).toHaveText(/\S/);
    release();
    await expect(page.getByTestId(`local-endpoint-${LAB.id}`)).toBeVisible();
    await expect(loading).toHaveText("");
    await step(page, "providers");

    // DeepSeek: open, Escape from the field and from Save both close the card back to its open button.
    await page.getByTestId("deepseek-key-open").focus(); await page.keyboard.press("Enter");
    await expect(page.getByTestId("deepseek-key-card")).toBeVisible();
    await expect(page.getByTestId("deepseek-key-status")).toHaveAttribute("role", "status");
    await expect.poll(() => focused(page)).toBe("deepseek-key");
    await step(page, "deepseek open");
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("deepseek-key-card")).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("deepseek-key-open");
    await page.keyboard.press("Enter");
    await page.getByTestId("deepseek-key").fill("sk-" + "a1B2c3D4e5F6g7H8i9J0k1L2m3");
    await page.getByTestId("deepseek-key-save").focus(); await page.keyboard.press("Escape");
    await expect(page.getByTestId("deepseek-key-card")).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("deepseek-key-open");

    // Local: a taken label and an empty address each send focus back to their field; the server's refusal focuses the address.
    await page.getByTestId("local-add").focus(); await page.keyboard.press("Enter");
    await expect.poll(() => focused(page)).toBe("local-add-label");
    await page.keyboard.type("Lab");
    await page.getByTestId("local-add-save").focus(); await page.keyboard.press("Enter");
    await expect(page.getByTestId("local-add-error")).toBeVisible();
    await expect.poll(() => focused(page)).toBe("local-add-label");
    await step(page, "local label taken");
    await page.getByTestId("local-add-label").fill("Home");
    await page.getByTestId("local-add-save").focus(); await page.keyboard.press("Enter");
    await expect.poll(() => focused(page)).toBe("local-add-url");
    await page.keyboard.type("http://10.0.0.9:8000");
    await page.getByTestId("local-add-save").focus(); await page.keyboard.press("Enter");
    await expect.poll(() => posted.length).toBe(1);
    await expect(page.getByTestId("local-add-error")).toBeVisible();
    await expect.poll(() => focused(page)).toBe("local-add-url");
    await step(page, "local refused");
    // Escape closes the form back to Add; so does Cancel.
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("local-add-form")).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("local-add");
    await page.keyboard.press("Enter");
    await page.getByTestId("local-add-cancel").focus(); await page.keyboard.press("Enter");
    await expect(page.getByTestId("local-add-form")).toHaveCount(0);
    await expect.poll(() => focused(page)).toBe("local-add");
  });
}
