import { existsSync, readFileSync } from "node:fs";
import { expect, test, type Page, type Route } from "@playwright/test";
import { signInAsOwner } from "./helpers";

// #1440 step 3 slice 2 [automapal-orcie-fe-4] (docs/design/plugins-settings-ui.md §10 item 2): Settings → Install a plugin, at 1280
// and 390, in English and 简体中文. Upload, a refusal, the approval form with its untick rules, the unsigned tick, and a secret value
// that goes to the server once at approve and is then nowhere in the page or its storage. The test server has no plugin host, so
// /api/plugins is mocked. If ORCIE_AXE names an axe.min.js file, the card and the form are also checked with axe (0 violations).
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

const CANARY = "canary-e2e-7c1d0a";
const manifest = {
  id: "acme-chat", name: "Acme Chat with a rather long plugin name", version: "1.2.0", author: "Acme Ltd", orcieApi: "^1", entry: "dist/index.js", runtime: "node20",
  ports: { signin: [{ id: "sso", label: "Acme SSO" }], notify: [{ id: "dm", label: "Acme DM", link: true }], hooks: [{ path: "events-with-a-long-path-name" }] },
  net: ["api.acme.example", "files.a-very-long-subdomain-name.acme.example"],
  secrets: [
    { name: "ACME_TOKEN", label: "API token", hosts: ["api.acme.example"] },
    { name: "ACME_FILES", label: "Files key", hosts: ["files.a-very-long-subdomain-name.acme.example"] },
  ],
  people: ["link"],
};

async function mockPlugins(page: Page, badge: "verified" | "unsigned") {
  const seen = { uploads: 0, approvals: [] as unknown[], cancels: [] as string[] };
  await page.route(/\/api\/local\/mcp(\?|$)/, (r) => r.fulfill({ json: { servers: [], connectors: [] } }));
  await page.route(/\/api\/plugins$/, (r: Route) => r.fulfill({ json: { docker: true, plugins: [] } }));
  await page.route(/\/api\/plugins\/packages$/, (r: Route) => {
    seen.uploads++;
    // The first upload is refused with a manifest field, so the refusal shows; the next one is read.
    if (seen.uploads === 1) return r.fulfill({ status: 400, json: { code: "bad_manifest", field: "net[2]" } });
    return r.fulfill({ json: { pendingId: `p_${seen.uploads}`, badge, manifest } });
  });
  await page.route(/\/api\/plugins\/packages\/[^/]+$/, (r: Route) => { seen.cancels.push(new URL(r.request().url()).pathname.split("/").pop()!); return r.fulfill({ status: 204 }); });
  await page.route(/\/api\/plugins\/acme-chat\/approve$/, (r: Route) => {
    seen.approvals.push(JSON.parse(r.request().postData() ?? "{}"));
    return r.fulfill({ json: { id: "acme-chat", name: manifest.name, version: "1.2.0", state: "starting", badge } });
  });
  return seen;
}
const pick = (page: Page) => page.getByTestId("plugins-install-file").setInputFiles({ name: "acme.orcieplugin", mimeType: "application/gzip", buffer: Buffer.from("x") });

for (const [w, h] of [[1280, 800], [390, 844]] as const) for (const zh of [false, true]) {
  const at = `at ${w}${zh ? " in 简体中文" : ""}`;
  const setUp = async (page: Page) => {
    await signInAsOwner(page.request);
    await page.setViewportSize({ width: w, height: h });
    if (zh) await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
  };

  test(`#1440 install a plugin: refusal, untick rules, and the secret is gone after approve ${at}`, async ({ page }) => {
    await setUp(page);
    const seen = await mockPlugins(page, "verified");
    await page.goto("/settings/connectors");
    await page.getByTestId("plugins-install").click();
    await expect(page.getByTestId("plugins-install-file")).toBeFocused();
    await axeClean(page, "file step");

    // A refusal says why, takes focus, and keeps the card.
    await pick(page);
    await page.getByTestId("plugins-install-check").click();
    await expect(page.getByTestId("plugins-install-error")).toBeFocused();
    await expect(page.getByTestId("plugins-install-error")).toContainText("net[2]");
    expect(await overflow(page)).toBe(0);
    await axeClean(page, "refused");

    // The form: everything ticked; unticking a host unticks its slot and hides its field.
    await page.getByTestId("plugins-install-check").click();
    const form = page.getByTestId("plugins-approve");
    await expect(form).toBeVisible();
    await expect(page.getByTestId("plugins-badge")).toHaveAttribute("data-badge", "verified");
    await expect(page.getByTestId("plugins-approve-unsigned")).toHaveCount(0);
    const box = (k: string) => page.locator(`[data-grant="${k}"]`);
    await box("net:files.a-very-long-subdomain-name.acme.example").uncheck();
    await expect(box("secret:ACME_FILES")).not.toBeChecked();
    await expect(page.getByTestId("plugins-secret-why")).toBeVisible();
    await expect(page.locator("[data-secret=ACME_FILES]")).toHaveCount(0);
    await box("people:link").uncheck();
    await expect(page.getByTestId("plugins-people-off")).toBeVisible();
    await page.locator("[data-secret=ACME_TOKEN]").fill(CANARY);
    expect(await overflow(page)).toBe(0);
    await axeClean(page, "approve form");

    await page.getByTestId("plugins-approve-submit").click();
    await expect(page.getByTestId("plugins-note")).toBeFocused();
    expect(seen.approvals).toEqual([{
      pendingId: "p_2",
      grants: { ports: manifest.ports, net: ["api.acme.example"], secrets: ["ACME_TOKEN"], people: [] },
      secrets: { ACME_TOKEN: CANARY },
    }]);
    // §4: the value went to the server once; nothing in the page or its storage still holds it.
    const traces = await page.evaluate((c) => {
      const inputs = [...document.querySelectorAll("input")].map((i) => i.value).join("\n");
      const store = (s: Storage) => Object.keys(s).map((k) => `${k}=${s.getItem(k)}`).join("\n");
      return { html: document.documentElement.outerHTML.includes(c), inputs: inputs.includes(c), local: store(localStorage).includes(c), session: store(sessionStorage).includes(c), url: location.href.includes(c) };
    }, CANARY);
    expect(traces).toEqual({ html: false, inputs: false, local: false, session: false, url: false });
    expect(await overflow(page)).toBe(0);
    await axeClean(page, "installed");
  });

  test(`#1440 an unsigned plugin needs the tick; Escape drops the upload ${at}`, async ({ page }) => {
    await setUp(page);
    const seen = await mockPlugins(page, "unsigned");
    seen.uploads = 1; // skip the refusal
    await page.goto("/settings/connectors");
    await page.getByTestId("plugins-install").click();
    await pick(page);
    await page.getByTestId("plugins-install-check").click();
    await expect(page.getByTestId("plugins-badge")).toHaveAttribute("data-badge", "unsigned");
    const submit = page.getByTestId("plugins-approve-submit");
    await expect(submit).toHaveAttribute("aria-disabled", "true");
    expect(await overflow(page)).toBe(0);
    await axeClean(page, "unsigned form");
    // Playwright won't click an aria-disabled button, so press it from the keyboard: it stays focusable and says why.
    await submit.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("plugins-approve-unsigned")).toBeFocused();
    expect(seen.approvals).toHaveLength(0);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("plugins-approve")).toHaveCount(0);
    await expect(page.getByTestId("plugins-install")).toBeFocused();
    await expect.poll(() => seen.cancels).toEqual(["p_2"]);

    await page.getByTestId("plugins-install").click();
    await pick(page);
    await page.getByTestId("plugins-install-check").click();
    await page.getByTestId("plugins-approve-unsigned").check();
    await expect(submit).toHaveAttribute("aria-disabled", "false");
    await submit.click();
    await expect(page.getByTestId("plugins-note")).toBeFocused();
    expect(seen.approvals[0]).toMatchObject({ pendingId: "p_3", acceptUnsigned: true });
  });
}
