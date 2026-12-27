import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page, type Route } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #1440 step 3 [automapal-orcie-fe-4] (docs/design/plugins-settings-ui.md §2, §8, §11 item 8): Settings → Plugins, Review an
// unapproved row, at 1280 and 390, in English and 简体中文. Review reads GET /api/plugins/packages/:pendingId and reopens the approve
// form; a 410 {code:"expired"} says so with Choose file and the list is read again (the row is gone). The test server has no plugin
// host, so /api/plugins is mocked. If ORCIE_AXE names an axe.min.js file, each state is also checked with axe (0 violations).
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

const manifest = {
  id: "acme-chat", name: "Acme Chat with a rather long plugin name", version: "1.2.0", author: "Acme Ltd", orcieApi: "^1", entry: "dist/index.js", runtime: "node20",
  ports: { notify: [{ id: "dm", label: "Acme DM", link: true }] },
  net: ["api.acme.example"],
  secrets: [{ name: "ACME_TOKEN", label: "API token", hosts: ["api.acme.example"] }],
  people: ["link"],
};
const row = {
  id: "acme-chat", name: manifest.name, version: "1.2.0", author: "Acme Ltd", badge: "verified", state: "unapproved", signInOnly: 0,
  grants: { ports: {}, net: [], secrets: [], people: [] }, slots: [], pendingId: "p_7",
};

async function mockPlugins(page: Page, upload: "ok" | "expired") {
  const seen = { lists: 0, reads: 0, cancels: [] as string[], approvals: [] as unknown[], gone: false };
  await page.route(/\/api\/local\/mcp(\?|$)/, (r) => r.fulfill({ json: { servers: [], connectors: [] } }));
  await page.route(/\/api\/plugins$/, (r: Route) => { seen.lists++; return r.fulfill({ json: { docker: true, plugins: seen.gone ? [] : [row] } }); });
  await page.route(/\/api\/plugins\/packages\/[^/]+$/, (r: Route) => {
    const id = new URL(r.request().url()).pathname.split("/").pop()!;
    if (r.request().method() === "DELETE") { seen.cancels.push(id); return r.fulfill({ status: 204 }); }
    seen.reads++;
    if (upload === "expired") { seen.gone = true; return r.fulfill({ status: 410, json: { code: "expired" } }); }
    return r.fulfill({ json: { pendingId: id, badge: "verified", manifest } });
  });
  await page.route(/\/api\/plugins\/acme-chat\/approve$/, (r: Route) => {
    seen.approvals.push(JSON.parse(r.request().postData() ?? "{}"));
    seen.gone = true;
    return r.fulfill({ json: { id: "acme-chat", name: manifest.name, version: "1.2.0", state: "starting", badge: "verified" } });
  });
  return seen;
}

for (const [w, h] of [[1280, 800], [390, 844]] as const) for (const zh of [false, true]) {
  const at = `at ${w}${zh ? " in 简体中文" : ""}`;
  const setUp = async (page: Page) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width: w, height: h });
    if (zh) await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
  };

  test(`#1440 Review reopens the approve form; Escape drops it, Review again and approve ${at}`, async ({ page }) => {
    await setUp(page);
    const seen = await mockPlugins(page, "ok");
    await page.goto("/settings/connectors");
    const review = page.getByTestId("plugins-review");
    await expect(review).toBeVisible();
    expect(await overflow(page)).toBe(0);
    await axeClean(page, "row with Review");

    await review.click();
    const form = page.getByTestId("plugins-approve");
    await expect(form).toBeVisible();
    await expect(form.locator("input").first()).toBeFocused();
    expect(seen.reads).toBe(1);
    expect(await overflow(page)).toBe(0);
    await axeClean(page, "reviewed form");

    await page.keyboard.press("Escape");
    await expect(form).toHaveCount(0);
    await expect(page.getByTestId("plugins-install")).toBeFocused();
    await expect.poll(() => seen.cancels).toEqual(["p_7"]);

    await review.click();
    await expect(form).toBeVisible();
    expect(seen.reads).toBe(2);
    await page.locator("[data-secret=ACME_TOKEN]").fill("x");
    const lists = seen.lists;
    await page.getByTestId("plugins-approve-submit").click();
    await expect(page.getByTestId("plugins-note")).toBeFocused();
    expect(seen.approvals[0]).toMatchObject({ pendingId: "p_7" });
    await expect.poll(() => seen.lists).toBeGreaterThan(lists);
    await expect(page.getByTestId("plugins-review")).toHaveCount(0);
  });

  test(`#1440 Review of an expired upload says so, offers Choose file, and the row goes ${at}`, async ({ page }) => {
    await setUp(page);
    const seen = await mockPlugins(page, "expired");
    await page.goto("/settings/connectors");
    await page.getByTestId("plugins-review").click();
    const note = page.getByTestId("plugins-note");
    await expect(note).toBeFocused();
    await expect(note).toHaveAttribute("role", "alert");
    await expect(page.getByTestId("plugins-approve")).toHaveCount(0);
    await expect(page.getByTestId("plugins-review")).toHaveCount(0);
    expect(seen.lists).toBeGreaterThanOrEqual(2);
    expect(await overflow(page)).toBe(0);
    await axeClean(page, "expired");

    await page.getByTestId("plugins-choose-file").click();
    await expect(page.getByTestId("plugins-install-file")).toBeFocused();
    await expect(note).toHaveCount(0);
  });
}
