// #1440 step 3 slice 3 [automapal-orcie-fe-3]: an installed plugin's Settings, Update and Remove (docs/design/plugins-settings-ui.md
// §4, §5, §9) at 1280 and 390 px, en and zh-CN, by keyboard. The routes are mocked as §8 proposes them. A secret is saved and cleared
// and its value is never in the page or storage; an update with more grants is put off with Not now and approved from Review update
// with one new grant unticked; Remove of a plugin that is already gone (404) reloads the list. Nothing scrolls sideways and axe
// (ORCIE_AXE) finds nothing at each step.
import { readFileSync } from "node:fs";
import { expect, test, type Page, type Route } from "@playwright/test";
import { ownServer } from "./own-server";
test.use({ bypassCSP: true });
const AXE = process.env.ORCIE_AXE ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
const CANARY = "canary-fe3-1440-secret-value";
const focusedId = (page: Page) => page.evaluate(() => { const e = document.activeElement as HTMLElement | null; return !e || e === document.body ? "BODY" : e.dataset.testid ?? e.tagName; });
async function check(page: Page, label: string, focus?: string) {
  if (focus) await expect.poll(() => focusedId(page), { message: `${label}: focus` }).toBe(focus);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${label}: overflow`).toBeLessThanOrEqual(0);
  const leaked = await page.evaluate((c) => [document.documentElement.outerHTML, JSON.stringify(localStorage), JSON.stringify(sessionStorage)]
    .concat([...document.querySelectorAll("input")].map((i) => i.value)).some((s) => s.includes(c)), CANARY);
  expect(leaked, `${label}: secret value in the page`).toBe(false);
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[]; html: string }[] }[] }> } };
    const r = await w.axe.run({ include: [['[data-testid="plugins-installed"]']] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ") + " " + n.html.slice(0, 120)).join(" | ")}`);
  });
  expect(v, `${label}: axe`).toEqual([]);
}
const srv = ownServer("fe3-1440m");
test.beforeAll(async () => { await srv.setup(); });
test.afterAll(async () => { await srv.teardown(); });

type Grants = { ports: Record<string, unknown[]>; net: string[]; secrets: string[]; people: string[] };
const TOKEN = { name: "NTFY_TOKEN", label: "ntfy token", hosts: ["ntfy.sh"] };
const extra: Grants = { ports: { hooks: [{ path: "in" }] }, net: ["api.ntfy.sh"], secrets: [], people: ["link"] };

for (const lang of ["en", "zh-CN"]) for (const width of [1280, 390]) test(`manage an installed plugin by keyboard at ${width} px, ${lang}`, async ({ page }) => {
  test.setTimeout(120_000);
  const tag = `${lang} ${width}`;
  const ntfy = { id: "ntfy", name: "ntfy", version: "1.2.0", author: "Example", badge: "verified", state: "running", signInOnly: 0,
    grants: { ports: { notify: [{ id: "push", label: "ntfy" }] }, net: ["ntfy.sh"], secrets: ["NTFY_TOKEN"], people: [] } as Grants,
    slots: [{ ...TOKEN, set: false, setAt: undefined as string | undefined }] };
  const okta = { id: "okta", name: "Okta sign-in", version: "3.0.0", author: "Example", badge: "verified", state: "running", signInOnly: 0,
    grants: { ports: {}, net: [], secrets: [], people: [] }, slots: [] };
  let plugins: object[] = [ntfy, okta];
  const puts: unknown[] = [], approves: { grants: Grants }[] = [], drops: string[] = [];
  const pkg = { pendingId: "pk_1", manifest: { id: "ntfy", name: "ntfy", version: "2.0.0", secrets: [TOKEN] }, badge: "verified",
    update: { from: "1.2.0", moreGrants: true, newGrants: extra } };
  await page.route("**/api/plugins", (r: Route) => r.fulfill({ json: { docker: true, plugins } }));
  await page.route(/\/api\/plugins\/.+$/, (r: Route) => {
    const q = r.request(), path = new URL(q.url()).pathname, m = q.method();
    if (path === "/api/plugins/packages" && m === "POST") return r.fulfill({ json: pkg });
    if (path === "/api/plugins/packages/pk_1" && m === "GET") return r.fulfill({ json: pkg });
    if (path === "/api/plugins/packages/pk_1" && m === "DELETE") { drops.push(path); return r.fulfill({ status: 204, body: "" }); }
    if (path === "/api/plugins/ntfy/secrets/NTFY_TOKEN" && m === "PUT") {
      puts.push(q.postDataJSON()); ntfy.slots[0]!.set = true; ntfy.slots[0]!.setAt = new Date().toISOString();
      return r.fulfill({ json: { name: "NTFY_TOKEN", set: true, setAt: ntfy.slots[0]!.setAt } });
    }
    if (path === "/api/plugins/ntfy/secrets/NTFY_TOKEN" && m === "DELETE") { ntfy.slots[0]!.set = false; return r.fulfill({ json: { name: "NTFY_TOKEN", set: false } }); }
    if (path === "/api/plugins/ntfy/approve" && m === "POST") {
      const body = q.postDataJSON() as { grants: Grants }; approves.push(body);
      Object.assign(ntfy, { version: "2.0.0", grants: body.grants });
      return r.fulfill({ json: ntfy });
    }
    // Okta was removed elsewhere meanwhile: the server says 404 and the list no longer has it.
    if (path === "/api/plugins/okta" && m === "DELETE") { plugins = [ntfy]; return r.fulfill({ status: 404, json: { error: "not_found" } }); }
    return r.fulfill({ status: 404, json: { error: "unmocked" } });
  });
  const { cookies } = await srv.owner();
  await page.addInitScript((l) => localStorage.setItem("orcie.locale", l), lang);
  await page.context().addCookies(cookies);
  await page.setViewportSize({ width, height: width === 390 ? 844 : 800 });
  await page.goto(`${srv.base()}/settings/connectors`);
  const block = page.getByTestId("plugins-installed");
  await expect(block.getByTestId("plugins-row")).toHaveCount(2);
  await expect(page.locator("html")).toHaveAttribute("lang", lang);
  const rowOf = (id: string) => block.locator(`[data-testid="plugins-row"][data-plugin="${id}"]`);
  const nt = rowOf("ntfy");

  // Settings opens the grants and the secret slot; Save sends the value once and leaves the field empty; Clear asks first.
  const settings = nt.getByTestId("plugins-settings");
  await settings.focus(); await page.keyboard.press("Enter");
  await expect(settings).toHaveAttribute("aria-expanded", "true");
  await expect(nt.getByTestId("plugins-secret-state")).toHaveAttribute("data-set", "false");
  await check(page, `${tag} settings`, "plugins-settings");
  await nt.getByTestId("plugins-secret-input").focus();
  await page.keyboard.type(CANARY);
  await nt.getByTestId("plugins-secret-save").focus(); await page.keyboard.press("Enter");
  await expect(nt.getByTestId("plugins-secret-state")).toHaveAttribute("data-set", "true");
  await expect(nt.getByTestId("plugins-secret-input")).toHaveValue("");
  expect(puts).toEqual([{ value: CANARY }]);
  await expect(page.getByTestId("plugins-note")).toHaveAttribute("role", "status");
  await check(page, `${tag} secret saved`);
  await nt.getByTestId("plugins-secret-clear").focus(); await page.keyboard.press("Enter");
  await expect(nt.getByTestId("plugins-secret-clear-yes")).toBeVisible();
  await check(page, `${tag} clear confirm`, "BUTTON");
  await page.keyboard.press("Escape");
  await check(page, `${tag} clear escape`, "plugins-secret-clear");
  await page.keyboard.press("Enter");
  await nt.getByTestId("plugins-secret-clear-yes").focus(); await page.keyboard.press("Enter");
  await expect(nt.getByTestId("plugins-secret-state")).toHaveAttribute("data-set", "false");
  await check(page, `${tag} secret cleared`, "plugins-secret-input");
  await settings.focus(); await page.keyboard.press("Enter");
  await expect(settings).toHaveAttribute("aria-expanded", "false");

  // Update with more grants: Not now keeps it, Review update brings it back, one new grant is left out.
  await nt.getByTestId("plugins-update").focus(); await page.keyboard.press("Enter");
  await check(page, `${tag} update file`, "plugins-install-file");
  await nt.getByTestId("plugins-install-file").setInputFiles({ name: "ntfy-2.0.0.orcieplugin", mimeType: "application/octet-stream", buffer: Buffer.from("x") });
  await nt.getByTestId("plugins-install-check").focus(); await page.keyboard.press("Enter");
  await expect(nt.getByTestId("plugins-grant")).toHaveCount(3);
  await check(page, `${tag} more grants`, "P");
  await nt.getByTestId("plugins-update-notnow").focus(); await page.keyboard.press("Enter");
  await check(page, `${tag} held`, "plugins-update-review");
  expect(drops).toEqual([]);
  await page.keyboard.press("Enter");
  await expect(nt.getByTestId("plugins-grant")).toHaveCount(3);
  await nt.locator('[data-testid="plugins-grant"][data-grant="net:api.ntfy.sh"]').focus(); await page.keyboard.press("Space");
  await expect(nt.locator('[data-testid="plugins-grant"][data-grant="net:api.ntfy.sh"]')).not.toBeChecked();
  await check(page, `${tag} review`, "plugins-grant");
  await nt.getByTestId("plugins-update-confirm").focus(); await page.keyboard.press("Enter");
  await expect(nt.getByTestId("plugins-install-card")).toHaveCount(0);
  expect(approves.map((a) => a.grants)).toEqual([{ ports: { notify: [{ id: "push", label: "ntfy" }], hooks: [{ path: "in" }] }, net: ["ntfy.sh"], secrets: ["NTFY_TOKEN"], people: ["link"] }]);
  await expect(page.getByTestId("plugins-note")).toBeVisible();
  await expect(nt.getByTestId("plugins-update-review")).toHaveCount(0);
  await check(page, `${tag} updated`);

  // Remove Okta: it is already gone, so the list is read again and the heading takes focus.
  await rowOf("okta").getByTestId("plugins-remove").focus(); await page.keyboard.press("Enter");
  await expect(rowOf("okta").getByTestId("plugins-remove-confirm")).toBeVisible();
  await check(page, `${tag} remove confirm`, "plugins-remove-no");
  await page.keyboard.press("Tab");
  await check(page, `${tag} remove yes`, "plugins-remove-yes");
  await page.keyboard.press("Enter");
  await expect(block.getByTestId("plugins-row")).toHaveCount(1);
  await expect(page.getByTestId("plugins-note")).toHaveAttribute("role", "status");
  await check(page, `${tag} already gone`, "H3");
});
