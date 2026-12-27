// #1440 step 3 slice 3 [automapal-orcie-fe-3]: an installed plugin's Settings, Update and Remove (docs/design/plugins-settings-ui.md
// §4, §5, §9) on the real routes of slice 5 (§8), with no mocks: a server of the spec's own, an owner who passed two-step, and real
// packages signed with an author key made here. A normal server has no plugin hooks, so an approved plugin "runs" without Docker.
// Each step is checked in the page and again on the server (GET /api/plugins): a secret is saved and cleared and its value is never
// in the page or storage; an update with the same grants is swapped in; one with more grants is put off with Not now, comes back
// from Review update after a reload, and is approved with one new grant unticked; a downgrade says so and Cancel drops the upload;
// an unsigned update needs the same tick as an unsigned install; Remove asks first, No keeps it, Yes deletes it. Axe (ORCIE_AXE)
// finds nothing at each step.
import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { readFileSync } from "node:fs";
import { pluginAuthorMessage } from "@orcie/contract";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";
test.use({ bypassCSP: true });
const AXE = process.env.ORCIE_AXE ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
const CANARY = "canary-fe3-1440-real-secret";

// ---- packages: a ustar archive with the manifest and an entry, signed by an Ed25519 author key (plugin-host.md §8) ----
const enc = new TextEncoder();
function header(name: string, size: number, type = "0"): Buffer {
  const h = Buffer.alloc(512);
  const put = (off: number, s: string) => h.set(enc.encode(s), off);
  const oct = (n: number, len: number) => n.toString(8).padStart(len - 1, "0");
  put(0, name); put(100, oct(0o644, 8)); put(108, oct(0, 8)); put(116, oct(0, 8)); put(124, oct(size, 12)); put(136, oct(0, 12));
  h[156] = type.charCodeAt(0); put(257, "ustar"); put(263, "00");
  for (let i = 148; i < 156; i++) h[i] = 0x20;
  let sum = 0; for (const x of h) sum += x;
  put(148, `${oct(sum, 7)}\0`);
  return h;
}
function tar(files: Array<[string, string | null]>): Buffer {
  const parts: Buffer[] = [];
  for (const [name, data] of files) {
    if (data === null) { parts.push(header(name, 0, "5")); continue; }
    const b = Buffer.from(data);
    parts.push(header(name, b.length), Buffer.concat([b, Buffer.alloc((512 - (b.length % 512)) % 512)]));
  }
  parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}
const TOKEN = { name: "NTFY_TOKEN", label: "ntfy token", hosts: ["ntfy.sh"] };
const manifest = (id: string, version: string, over: Record<string, unknown> = {}) => ({
  id, name: id === "ntfy" ? "ntfy" : "Okta sign-in", version, author: "Example", orcieApi: "^1", entry: "dist/main.js", runtime: "node20",
  ...(id === "ntfy" ? { ports: { notify: [{ id: "push", label: "ntfy" }] }, net: ["ntfy.sh"], secrets: [TOKEN] } : { ports: { notify: [{ id: "dm", label: "Okta" }] }, net: [] }),
  ...over,
});
const pkg = (m: object) => tar([["orcie-plugin.json", JSON.stringify(m)], ["dist/", null], ["dist/main.js", "export {};\n"]]);
const author = generateKeyPairSync("ed25519").privateKey;
const rawKey = (k: KeyObject) => String((k.export({ format: "jwk" }) as { x: string }).x);
function sigOf(bytes: Buffer, id: string, version: string): Buffer {
  const digest = createHash("sha256").update(bytes).digest("hex");
  const s = sign(null, Buffer.from(pluginAuthorMessage(id, version, digest)), author).toString("base64url");
  return Buffer.from(`${JSON.stringify({ v: 1, author: { key: rawKey(author), sig: s } })}\n`);
}
const file = (name: string, buffer: Buffer) => ({ name, mimeType: "application/octet-stream", buffer });

// ---- the page ----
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

// ---- the server ----
const srv = ownServer("fe3-1440mr");
test.beforeAll(async () => { await srv.setup(); });
test.afterAll(async () => { await srv.teardown(); });
type Row = { id: string; version: string; state: string; grants: { net: string[]; secrets: string[] }; slots: { name: string; set: boolean }[]; held?: { version: string }; pendingId?: string };
const rows = async (api: APIRequestContext): Promise<Row[]> => {
  const r = await api.get("/api/plugins");
  expect(r.status()).toBe(200);
  return ((await r.json()) as { plugins: Row[] }).plugins;
};
const rowOn = async (api: APIRequestContext, id: string) => (await rows(api)).find((p) => p.id === id);
/** Installs a signed package through the routes the slice 2 card uses: upload, then approve with every grant it asks for. */
async function install(api: APIRequestContext, csrf: string, m: { id: string; version: string }) {
  const bytes = pkg(m);
  const up = await api.post("/api/plugins/packages", { headers: { [CSRF]: csrf },
    multipart: { file: { name: "p.orcieplugin", mimeType: "application/octet-stream", buffer: bytes }, sig: { name: "p.sig", mimeType: "application/octet-stream", buffer: sigOf(bytes, m.id, m.version) } } });
  expect(up.status(), await up.text()).toBe(201);
  const { pendingId } = (await up.json()) as { pendingId: string };
  const ok = await api.post(`/api/plugins/${m.id}/approve`, { headers: { [CSRF]: csrf }, data: { pendingId } });
  expect(ok.status(), await ok.text()).toBe(200);
}

test("Settings, Update and Remove on the real plugin routes, by keyboard", async ({ page }) => {
  test.setTimeout(150_000);
  const { request: api, csrf, cookies } = await srv.owner();
  await install(api, csrf, manifest("ntfy", "1.0.0"));
  await install(api, csrf, manifest("okta", "3.0.0"));
  expect((await rows(api)).map((p) => [p.id, p.version, p.state])).toEqual([["ntfy", "1.0.0", "running"], ["okta", "3.0.0", "running"]]);

  await page.context().addCookies(cookies);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${srv.base()}/settings/connectors`);
  const block = page.getByTestId("plugins-installed");
  await expect(block.getByTestId("plugins-row")).toHaveCount(2);
  const rowOf = (id: string) => block.locator(`[data-testid="plugins-row"][data-plugin="${id}"]`);
  const nt = rowOf("ntfy");
  await expect(nt.getByTestId("plugins-badge")).toHaveAttribute("data-badge", "unverified");

  // Settings: Save puts the value on the server and leaves the field empty; Clear asks first, then takes it off the server.
  const settings = nt.getByTestId("plugins-settings");
  await settings.focus(); await page.keyboard.press("Enter");
  await expect(nt.getByTestId("plugins-secret-state")).toHaveAttribute("data-set", "false");
  await check(page, "settings", "plugins-settings");
  await nt.getByTestId("plugins-secret-input").focus();
  await page.keyboard.type(CANARY);
  await nt.getByTestId("plugins-secret-save").focus(); await page.keyboard.press("Enter");
  await expect(nt.getByTestId("plugins-secret-state")).toHaveAttribute("data-set", "true");
  await expect(nt.getByTestId("plugins-secret-input")).toHaveValue("");
  expect((await rowOn(api, "ntfy"))?.slots).toEqual([expect.objectContaining({ name: "NTFY_TOKEN", set: true })]);
  expect(JSON.stringify(await (await api.get("/api/plugins")).json())).not.toContain(CANARY);
  await check(page, "secret saved");
  await page.reload();
  await expect(nt).toBeVisible();
  await settings.focus(); await page.keyboard.press("Enter");
  await expect(nt.getByTestId("plugins-secret-state")).toHaveAttribute("data-set", "true");
  await nt.getByTestId("plugins-secret-clear").focus(); await page.keyboard.press("Enter");
  await expect(nt.getByTestId("plugins-secret-clear-yes")).toBeVisible();
  await nt.getByTestId("plugins-secret-clear-yes").focus(); await page.keyboard.press("Enter");
  await expect(nt.getByTestId("plugins-secret-state")).toHaveAttribute("data-set", "false");
  expect((await rowOn(api, "ntfy"))?.slots).toEqual([expect.objectContaining({ name: "NTFY_TOKEN", set: false })]);
  await check(page, "secret cleared", "plugins-secret-input");
  await settings.focus(); await page.keyboard.press("Enter");

  const upload = async (version: string, over: Record<string, unknown> = {}, signed = true) => {
    const bytes = pkg(manifest("ntfy", version, over));
    await nt.getByTestId("plugins-update").focus(); await page.keyboard.press("Enter");
    await check(page, `update ${version} file`, "plugins-install-file");
    await nt.getByTestId("plugins-install-file").setInputFiles(file(`ntfy-${version}.orcieplugin`, bytes));
    if (signed) await nt.getByTestId("plugins-install-sig").setInputFiles(file(`ntfy-${version}.sig`, sigOf(bytes, "ntfy", version)));
    await nt.getByTestId("plugins-install-check").focus(); await page.keyboard.press("Enter");
  };

  // Update with the same grants: one confirm swaps it in, and the server runs 1.1.0.
  await upload("1.1.0");
  await expect(nt.getByTestId("plugins-update-confirm")).toBeVisible();
  await expect(nt.getByTestId("plugins-grant")).toHaveCount(0);
  await check(page, "same grants");
  await nt.getByTestId("plugins-update-confirm").focus(); await page.keyboard.press("Enter");
  await expect(nt.getByTestId("plugins-install-card")).toHaveCount(0);
  await expect.poll(async () => (await rowOn(api, "ntfy"))?.version).toBe("1.1.0");
  await expect(page.getByTestId("plugins-note")).toBeVisible();
  await check(page, "updated 1.1.0");

  // Update with more grants (a second host): Not now keeps the upload held on the server; after a reload Review update brings it
  // back; the new host is unticked, so the server holds 2.0.0 with only the grants 1.1.0 had.
  await upload("2.0.0", { net: ["ntfy.sh", "api.ntfy.sh"] });
  const newHost = nt.locator('[data-testid="plugins-grant"][data-grant="net:api.ntfy.sh"]');
  await expect(newHost).toBeVisible();
  await check(page, "more grants");
  await nt.getByTestId("plugins-update-notnow").focus(); await page.keyboard.press("Enter");
  await check(page, "held", "plugins-update-review");
  expect((await rowOn(api, "ntfy"))?.held).toEqual(expect.objectContaining({ version: "2.0.0" }));
  await page.reload();
  await nt.getByTestId("plugins-update-review").focus(); await page.keyboard.press("Enter");
  await expect(newHost).toBeVisible();
  await newHost.focus(); await page.keyboard.press("Space");
  await expect(newHost).not.toBeChecked();
  await check(page, "review", "plugins-grant");
  await nt.getByTestId("plugins-update-confirm").focus(); await page.keyboard.press("Enter");
  await expect(nt.getByTestId("plugins-install-card")).toHaveCount(0);
  await expect.poll(async () => (await rowOn(api, "ntfy"))?.version).toBe("2.0.0");
  const after = await rowOn(api, "ntfy");
  expect(after?.grants.net).toEqual(["ntfy.sh"]);
  expect(after?.held).toBeUndefined();
  await expect(nt.getByTestId("plugins-update-review")).toHaveCount(0);
  await check(page, "updated 2.0.0");

  // A downgrade says so; Cancel drops the upload on the server, and 2.0.0 keeps running.
  await upload("1.0.0");
  await expect(nt.getByTestId("plugins-update-downgrade")).toBeVisible();
  await check(page, "downgrade");
  const dropped = page.waitForResponse((r) => r.request().method() === "DELETE" && r.url().includes("/api/plugins/packages/"));
  await nt.getByTestId("plugins-update-cancel").focus(); await page.keyboard.press("Enter");
  expect((await dropped).status()).toBe(204);
  await expect(nt.getByTestId("plugins-install-card")).toHaveCount(0);
  const kept = await rowOn(api, "ntfy");
  expect([kept?.version, kept?.pendingId]).toEqual(["2.0.0", undefined]);
  await check(page, "downgrade cancelled", "plugins-update");

  // Remove Okta: the confirm takes focus on No, which keeps it; Yes deletes it on the server and the row goes.
  const ok = rowOf("okta");
  await ok.getByTestId("plugins-remove").focus(); await page.keyboard.press("Enter");
  await expect(ok.getByTestId("plugins-remove-confirm")).toBeVisible();
  await check(page, "remove confirm", "plugins-remove-no");
  await page.keyboard.press("Enter");
  await expect(ok.getByTestId("plugins-remove-confirm")).toHaveCount(0);
  await check(page, "remove no", "plugins-remove");
  expect((await rows(api)).map((p) => p.id)).toEqual(["ntfy", "okta"]);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await check(page, "remove yes", "plugins-remove-yes");
  await page.keyboard.press("Enter");
  await expect(block.getByTestId("plugins-row")).toHaveCount(1);
  await expect.poll(async () => (await rows(api)).map((p) => p.id)).toEqual(["ntfy"]);
  await expect(page.getByTestId("plugins-note")).toHaveAttribute("role", "status");
  await check(page, "removed");
});

test("an unsigned update of an unsigned plugin needs the unsigned tick, on the real routes", async ({ page }) => {
  test.setTimeout(60_000);
  const { request: api, csrf, cookies } = await srv.owner();
  const m = manifest("plain", "1.0.0", { name: "Plain", ports: { notify: [{ id: "p", label: "Plain" }] }, net: [], secrets: [] });
  const up = await api.post("/api/plugins/packages", { headers: { [CSRF]: csrf }, multipart: { file: file("p.orcieplugin", pkg(m)) } });
  expect(up.status(), await up.text()).toBe(201);
  const { pendingId } = (await up.json()) as { pendingId: string };
  expect((await api.post("/api/plugins/plain/approve", { headers: { [CSRF]: csrf }, data: { pendingId, acceptUnsigned: true } })).status()).toBe(200);
  await page.context().addCookies(cookies);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${srv.base()}/settings/connectors`);
  const row = page.locator('[data-testid="plugins-row"][data-plugin="plain"]');
  await expect(row.getByTestId("plugins-badge")).toHaveAttribute("data-badge", "unsigned");
  await row.getByTestId("plugins-update").focus(); await page.keyboard.press("Enter");
  await row.getByTestId("plugins-install-file").setInputFiles(file("plain-1.1.0.orcieplugin", pkg({ ...m, version: "1.1.0" })));
  await row.getByTestId("plugins-install-check").focus(); await page.keyboard.press("Enter");
  // Confirm waits for the tick: Enter on it sends nothing and moves focus to the tick.
  const tick = row.getByTestId("plugins-approve-unsigned");
  await expect(tick).not.toBeChecked();
  const confirm = row.getByTestId("plugins-update-confirm");
  await expect(confirm).toHaveAttribute("aria-disabled", "true");
  await check(page, "unsigned update");
  let approves = 0;
  page.on("request", (r) => { if (r.method() === "POST" && r.url().endsWith("/api/plugins/plain/approve")) approves++; });
  await confirm.focus(); await page.keyboard.press("Enter");
  await check(page, "unsigned blocked", "plugins-approve-unsigned");
  expect(approves).toBe(0);
  expect((await rowOn(api, "plain"))?.version).toBe("1.0.0");
  await page.keyboard.press("Space");
  await expect(tick).toBeChecked();
  await expect(confirm).not.toHaveAttribute("aria-disabled", "true");
  await confirm.focus(); await page.keyboard.press("Enter");
  await expect(row.getByTestId("plugins-install-card")).toHaveCount(0);
  await expect.poll(async () => (await rowOn(api, "plain"))?.version).toBe("1.1.0");
  expect(approves).toBe(1);
  await check(page, "unsigned updated", "plugins-update");
});
