import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page, type Route } from "@playwright/test";
import { ownServer } from "./own-server";

// #1440 slice 3b [automapal-orcie-frontend] (docs/design/plugin-host.md §2 "Owner-set URL slots", §7): a `url: true` slot at 1280
// and 390, en and 简体中文. The approve card takes a URL and shows only its host (a bad URL blocks Approve), Settings shows the
// approved host, and the update card takes the URL of a new URL slot. The test server has no plugin host, so /api/plugins is mocked
// in the wire shape this PR proposes. If ORCIE_AXE names an axe.min.js file, each state is also checked with axe (0 violations).
// It runs on its own server so the owner has passed the second factor (Update needs it). ORCIE_SHOTS=<dir> saves a screenshot of each state there.
test.use({ bypassCSP: true, reducedMotion: "reduce" });
const AXE = process.env.ORCIE_AXE && existsSync(process.env.ORCIE_AXE) ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
const SHOTS = process.env.ORCIE_SHOTS ?? "";
async function check(page: Page, label: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${label}: overflow`).toBe(0);
  expect(await page.evaluate(() => document.body.innerHTML), `${label}: path shown`).not.toContain("canary");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${label.replace(/\W+/g, "-")}.png`, fullPage: true });
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (d: Document, o: object) => Promise<{ violations: { id: string; nodes: { target: string[] }[] }[] }> } };
    const r = await w.axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  });
  expect(v, label).toEqual([]);
}

const URL_OK = "https://hooks.slack-like.example.com/services/T000/B000/canary-path?token=canary-query";
const HOOK = { name: "HOOK_URL", label: "Incoming webhook" };
const manifest = {
  id: "hook", name: "Webhook notices", version: "1.0.0", author: "Example", orcieApi: "^1", entry: "dist/index.js", runtime: "node20",
  ports: { notify: [{ id: "post", label: "Webhook" }] }, net: [], secrets: [{ ...HOOK, url: true }],
};
const rowOf = (over: Record<string, unknown> = {}) => ({
  id: "hook", name: manifest.name, version: "1.0.0", author: "Example", badge: "verified", state: "running", signInOnly: 0,
  grants: { ports: { notify: [{ id: "post", label: "Webhook" }] }, net: [], secrets: ["HOOK_URL"], people: [] },
  slots: [{ ...HOOK, url: true, hosts: [], set: true, urlHost: "hooks.slack-like.example.com" }], ...over,
});
const srv = ownServer("fe-1440-url");
test.beforeAll(async () => { await srv.setup(); });
test.afterAll(async () => { await srv.teardown(); });
const pick = (page: Page) => page.getByTestId("plugins-install-file").first().setInputFiles({ name: "hook.orcieplugin", mimeType: "application/gzip", buffer: Buffer.from("x") });

for (const [w, h] of [[1280, 800], [390, 844]] as const) for (const zh of [false, true]) {
  const tag = `${w}${zh ? "-zh" : "-en"}`;
  const setUp = async (page: Page) => {
    await page.context().addCookies((await srv.owner()).cookies);
    await page.setViewportSize({ width: w, height: h });
    if (zh) await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
    await page.route(/\/api\/local\/mcp(\?|$)/, (r) => r.fulfill({ json: { servers: [], connectors: [] } }));
  };

  test(`#1440 URL slot: approve shows the host, a bad URL blocks ${tag}`, async ({ page }) => {
    await setUp(page);
    const approvals: unknown[] = [];
    await page.route(/\/api\/plugins$/, (r: Route) => r.fulfill({ json: { docker: true, plugins: [] } }));
    await page.route(/\/api\/plugins\/packages$/, (r: Route) => r.fulfill({ json: { pendingId: "p_1", badge: "verified", manifest } }));
    await page.route(/\/api\/plugins\/hook\/approve$/, (r: Route) => { approvals.push(JSON.parse(r.request().postData() ?? "{}")); return r.fulfill({ json: rowOf({ state: "starting" }) }); });
    await page.goto(`${srv.base()}/settings/connectors`);
    await page.getByTestId("plugins-install").click();
    await pick(page);
    await page.getByTestId("plugins-install-check").click();
    const form = page.getByTestId("plugins-approve");
    const input = form.getByTestId("plugins-secret-input");
    await check(page, `${tag}-approve-empty`);
    await input.fill("https://hooks.slack-like.example.com:8443/canary");
    await expect(form.getByTestId("plugins-url-reason")).toHaveAttribute("data-reason", "bad_port");
    await expect(form.getByTestId("plugins-approve-submit")).toHaveAttribute("aria-disabled", "true");
    await form.getByTestId("plugins-approve-submit").click({ force: true });
    await expect(input).toBeFocused();
    expect(approvals).toHaveLength(0);
    await check(page, `${tag}-approve-bad`);
    await input.fill(URL_OK);
    await expect(form.getByTestId("plugins-url-host")).toHaveAttribute("data-host", "hooks.slack-like.example.com");
    await check(page, `${tag}-approve-host`);
    await form.getByTestId("plugins-approve-submit").click();
    await expect.poll(() => approvals.length).toBe(1);
    expect(approvals[0]).toMatchObject({ secrets: { HOOK_URL: URL_OK }, grants: { secrets: ["HOOK_URL"], net: [] } });
  });

  test(`#1440 URL slot: Settings shows the approved host, update takes a new URL slot ${tag}`, async ({ page }) => {
    await setUp(page);
    const base = rowOf({ grants: { ports: { notify: [{ id: "post", label: "Webhook" }] }, net: [], secrets: [], people: [] }, slots: [] });
    let plugins: unknown[] = [rowOf(), { ...base, id: "hook2", name: "Webhook notices (new)" }];
    await page.route(/\/api\/plugins$/, (r: Route) => r.fulfill({ json: { docker: true, plugins } }));
    await page.route(/\/api\/plugins\/packages$/, (r: Route) => r.fulfill({ json: {
      pendingId: "pend_1", badge: "verified", manifest: { ...manifest, id: "hook2", version: "1.1.0" },
      update: { from: "1.0.0", moreGrants: true, newGrants: { ports: {}, net: [], secrets: ["HOOK_URL"], people: [] } } } }));
    await page.route(/\/api\/plugins\/packages\/[^/]+$/, (r: Route) => r.fulfill({ status: 204 }));
    await page.goto(`${srv.base()}/settings/connectors`);
    const one = page.locator("[data-testid=plugins-row][data-plugin=hook]");
    await one.getByTestId("plugins-settings").click();
    await expect(one.getByTestId("plugins-secret-url-host")).toHaveAttribute("data-host", "hooks.slack-like.example.com");
    await check(page, `${tag}-settings-host`);
    await one.getByTestId("plugins-settings").click();
    const two = page.locator("[data-testid=plugins-row][data-plugin=hook2]");
    await two.getByTestId("plugins-update").click();
    await two.getByTestId("plugins-install-file").setInputFiles({ name: "hook.orcieplugin", mimeType: "application/gzip", buffer: Buffer.from("x") });
    await two.getByTestId("plugins-install-check").click();
    const field = two.getByTestId("plugins-secret-input");
    await field.fill(URL_OK);
    await expect(two.getByTestId("plugins-url-host")).toHaveAttribute("data-host", "hooks.slack-like.example.com");
    await check(page, `${tag}-update-host`);
    plugins = [];
  });
}
