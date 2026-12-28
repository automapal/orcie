// #1538 step 5 [automapal-orcie-fe-3]: install from the plugin store and the §5.2 auto-update rule (docs/design/plugin-store.md §5),
// end to end on a local test index. The index is built by orcie-plugins' own tools/build-index.mjs (vendored in
// fixtures/orcie-plugins/), signed here with an index key made here (§2.3), and served over https from 127.0.0.1 with a throwaway
// certificate the server trusts through NODE_EXTRA_CA_CERTS. Packages are signed by an author key made here and, for "Verified",
// counter-signed with an Orcie key the server is given for the test (plugin-host.md §8).
//
// Steps, each checked in the page and on the server:
//   seq 1  ntfy 1.0.0, verified. The owner opens Browse and installs it by keyboard through the existing approval card;
//          GET /api/plugins shows 1.0.0, audited `plugin.installed ntfy 1.0.0 verified store`.
//   seq 2  1.1.0, signed by the author only (unverified): "Update available 1.1.0", nothing installed (§5.2 rule 3).
//   seq 3  the same 1.1.0 bytes gain the Orcie counter-signature (§4.3): the server updates by itself, audited
//          `plugin.updated ntfy 1.1.0 verified store auto`.
//   seq 4  1.2.0, verified, with a new net host (moreGrants): not automatic (rule 6); Update opens the card with the new grant.
//   seq 5  2.0.0, verified, the same grants as 1.1.0: not automatic, a major (rule 5).
// Rule 7 (stale) is left to the server's unit tests: it needs the index to expire, 14 days on the test clock.
//
// The page side is the Browse tab: the testids in docs/spec/08 §1.2 (plugins-tab-browse, plugins-store, plugins-store-row,
// -badge, -install, -installed, -update) and the GET /api/plugins/store shape in apps/web/src/api.ts (PluginStoreView, StoreRow).
// Install switches to Installed and opens plugins-approve; Update opens the row's update card.
// Server test settings (test-plugin-store.ts):
//   - ORCIE_PLUGIN_STORE_URL / ORCIE_PLUGIN_STORE_KEY (§3.1) point the server at the local mirror;
//   - ORCIE_TEST_PLUGIN_STORE_LOOPBACK=1 (with ORCIE_TEST_LOGIN=1) lets that mirror be https://localhost:<port>, for the index and its download URLs;
//   - ORCIE_TEST_PLUGIN_ORCIE_KEY=<kid>:<raw base64url> (with ORCIE_TEST_LOGIN=1) adds one Orcie counter-sign key.
import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { pluginAuthorMessage, pluginOrcieMessage } from "@orcie/contract";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { ownServer } from "./own-server";
import { tar } from "./plugin-package";
test.use({ bypassCSP: true });
const AXE = process.env.ORCIE_AXE ? readFileSync(process.env.ORCIE_AXE, "utf8") : "";
const ROOT = path.resolve(__dirname, "../../..");
const BUILD_INDEX = path.join(__dirname, "../fixtures/orcie-plugins/build-index.mjs");

// ---- keys: the author's, Orcie's counter-sign key, and the index key (three different keys, §9 choice 2) ----
const rawKey = (k: KeyObject) => String((k.export({ format: "jwk" }) as { x: string }).x);
const author = generateKeyPairSync("ed25519").privateKey;
const orcie = generateKeyPairSync("ed25519").privateKey;
const indexKey = generateKeyPairSync("ed25519").privateKey;
const KID = "e2e-1538";

// ---- packages ----
const manifest = (version: string, net = ["ntfy.sh"]) => ({
  id: "ntfy", name: "ntfy", version, author: "Example", orcieApi: "^1", entry: "dist/main.js", runtime: "node20",
  ports: { notify: [{ id: "push", label: "ntfy" }] }, net,
});
const pkg = (version: string, net?: string[]) => tar([["orcie-plugin.json", JSON.stringify(manifest(version, net))], ["dist/", null], ["dist/main.js", `export const v = "${version}";\n`]]);
const digestOf = (b: Buffer) => createHash("sha256").update(b).digest("hex");
function sigOf(bytes: Buffer, version: string, verified: boolean): Buffer {
  const d = digestOf(bytes);
  const a = { key: rawKey(author), sig: sign(null, Buffer.from(pluginAuthorMessage("ntfy", version, d)), author).toString("base64url") };
  const o = verified ? { orcie: { kid: KID, sig: sign(null, Buffer.from(pluginOrcieMessage("ntfy", version, d, a.key)), orcie).toString("base64url") } } : {};
  return Buffer.from(`${JSON.stringify({ v: 1, author: a, ...o })}\n`);
}

// ---- the local store: an orcie-plugins tree, build-index.mjs, and an https mirror of dist/ ----
let work = "";
let store: Server | undefined;
let storePort = 0;
const served = new Map<string, Buffer>(); // url path -> bytes
const hits: string[] = [];
let previous: string | undefined;
const tree = () => path.join(work, "orcie-plugins");

/** Publishes `bytes` as the current version (dist/ntfy.orcieplugin plus releases/<v>.sig), runs build-index.mjs, signs the index. */
function publish(version: string, bytes: Buffer, verified: boolean): { seq: number; versions: string[] } {
  writeFileSync(path.join(tree(), "dist", "ntfy.orcieplugin"), bytes);
  writeFileSync(path.join(tree(), "plugins", "ntfy", "releases", `${version}.sig`), sigOf(bytes, version, verified));
  const args = [path.join(tree(), "tools", "build-index.mjs"), "--base-url", `https://localhost:${storePort}/download/`, "--now", new Date().toISOString()];
  if (previous) args.push("--previous", previous);
  let out = "";
  try {
    out = execFileSync(process.execPath, args, { env: { PATH: process.env.PATH ?? "", ORCIE_DIR: ROOT }, stdio: "pipe" }).toString("utf8");
  } catch (e) {
    const x = e as { stdout?: Buffer; stderr?: Buffer };
    throw new Error(`build-index.mjs refused ${version}:\n${x.stdout ?? ""}${x.stderr ?? ""}`);
  }
  if (!existsSync(path.join(tree(), "dist", "index.json"))) throw new Error(`build-index.mjs wrote no dist/index.json for ${version}:\n${out}`);
  const bytesOfIndex = readFileSync(path.join(tree(), "dist", "index.json"));
  const index = JSON.parse(bytesOfIndex.toString("utf8")) as { seq: number; plugins: { versions: { version: string }[] }[] };
  previous = path.join(work, `index-${index.seq}.json`);
  writeFileSync(previous, bytesOfIndex);
  const msg = `orcie-plugin-index/v1\n${index.seq}\n${digestOf(bytesOfIndex)}`;
  served.set("/index.json", bytesOfIndex);
  served.set("/index.json.sig", Buffer.from(JSON.stringify({ v: 1, kid: "e2e-index", sig: sign(null, Buffer.from(msg), indexKey).toString("base64url") })));
  served.set(`/download/ntfy-v${version}/ntfy-${version}.orcieplugin`, bytes);
  return { seq: index.seq, versions: index.plugins[0]?.versions.map((v) => v.version) ?? [] };
}

const env: Record<string, string> = {};
const srv = ownServer("fe3-1538", env);
test.beforeAll(async () => {
  test.setTimeout(180_000);
  if (!existsSync(path.join(ROOT, "packages/plugin-sdk/dist/index.js"))) {
    execFileSync("npm", ["run", "build", "-w", "@orcie/plugin-sdk"], { cwd: ROOT, stdio: "pipe" }); // build-index.mjs loads the SDK's dist
  }
  // The real path: on macOS TMPDIR is under /var, a link to /private/var. build-index.mjs runs its CLI only when
  // import.meta.url (the real path) equals argv[1], so through the link it would exit 0 and write nothing.
  work = realpathSync(mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "fe3-1538-")));
  execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-days", "1",
    "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1",
    "-keyout", path.join(work, "key.pem"), "-out", path.join(work, "cert.pem")], { stdio: "pipe" });
  for (const d of ["tools", "dist", "plugins/ntfy/releases"]) mkdirSync(path.join(tree(), d), { recursive: true });
  copyFileSync(BUILD_INDEX, path.join(tree(), "tools", "build-index.mjs"));
  writeFileSync(path.join(tree(), "plugins/ntfy/README.md"), "# ntfy\n\nSends Orcie's notifications to an ntfy topic.\n");
  writeFileSync(path.join(tree(), "plugins/ntfy/author.json"), `${JSON.stringify({ key: rawKey(author) })}\n`);

  store = createServer({ key: readFileSync(path.join(work, "key.pem")), cert: readFileSync(path.join(work, "cert.pem")) }, (req, res) => {
    const p = (req.url ?? "").split("?")[0] ?? "";
    hits.push(p);
    const b = served.get(p);
    if (req.method !== "GET" || !b) { res.writeHead(404).end(); return; }
    res.writeHead(200, { "content-type": p.endsWith(".orcieplugin") ? "application/octet-stream" : "application/json", "content-length": b.length }).end(b);
  });
  await new Promise<void>((r) => store!.listen(0, "127.0.0.1", r));
  storePort = (store.address() as AddressInfo).port;

  Object.assign(env, {
    NODE_EXTRA_CA_CERTS: path.join(work, "cert.pem"),
    ORCIE_PLUGIN_STORE_URL: `https://localhost:${storePort}/index.json`,
    ORCIE_PLUGIN_STORE_KEY: rawKey(indexKey),
    ORCIE_TEST_PLUGIN_STORE_LOOPBACK: "1",
    ORCIE_TEST_PLUGIN_ORCIE_KEY: `${KID}:${rawKey(orcie)}`,
  });
  await srv.setup();
});
test.afterAll(async () => {
  await srv.teardown();
  await new Promise<void>((r) => (store ? store.close(() => r()) : r()));
  if (work) rmSync(work, { recursive: true, force: true });
});

// ---- the server's view ----
// As apps/web/src/api.ts reads it (PR 1548 PluginStoreView / StoreRow), cut to what this test checks.
// plugin-store.md §7 (and PR 1574): `offline` is only there when true, `installed` also carries its badge.
type StoreRow = { id: string; latest: { version: string; badge: "verified" | "unverified" }; installed?: { version: string; badge: string }; update?: { version: string; auto: boolean } };
type StoreAnswer = { stale: boolean; offline?: true; autoUpdate: boolean; plugins: StoreRow[] };
type Row = { id: string; version: string; grants: { net: string[] }; held?: { version: string } };
/** The store answer; `refresh` asks for a new fetch, at most once a minute (§3.2), so the test clock moves 61 s first. */
async function storeOf(api: APIRequestContext, refresh = false): Promise<StoreAnswer> {
  if (refresh) await srv.advance(61_000);
  const r = await api.get(`/api/plugins/store${refresh ? "?refresh=1" : ""}`);
  expect(r.status(), await r.text()).toBe(200);
  return (await r.json()) as StoreAnswer;
}
const ntfyOf = async (api: APIRequestContext) => {
  const r = await api.get("/api/plugins");
  expect(r.status()).toBe(200);
  return ((await r.json()) as { plugins: Row[] }).plugins.find((p) => p.id === "ntfy");
};
const auditLines = async (api: APIRequestContext, kind: string) => {
  const r = await api.get(`/api/audit?kind=${kind}`);
  expect(r.status()).toBe(200);
  return JSON.stringify(await r.json());
};

// ---- the page ----
const focusedId = (page: Page) => page.evaluate(() => { const e = document.activeElement as HTMLElement | null; return !e || e === document.body ? "BODY" : e.dataset.testid ?? e.tagName; });
async function check(page: Page, label: string, focus?: string) {
  if (focus) await expect.poll(() => focusedId(page), { message: `${label}: focus` }).toBe(focus);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${label}: overflow`).toBeLessThanOrEqual(0);
  if (!AXE) return;
  await page.addScriptTag({ content: AXE });
  const v = await page.evaluate(async () => {
    const w = window as unknown as { axe: { run: (c: object, o: object) => Promise<{ violations: { id: string; nodes: { target: string[]; html: string }[] }[] }> } };
    const r = await w.axe.run({ include: [['[data-testid="plugins-tabs"]']] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] } });
    return r.violations.map((x) => `${x.id}: ${x.nodes.map((n) => n.target.join(" ") + " " + n.html.slice(0, 120)).join(" | ")}`);
  });
  expect(v, `${label}: axe`).toEqual([]);
}
async function openBrowse(page: Page) {
  await page.goto(`${srv.base()}/settings/connectors`);
  const tab = page.getByTestId("plugins-tab-browse");
  await tab.focus(); await page.keyboard.press("Enter");
  await expect(tab).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("plugins-store")).toBeVisible();
  return page.locator('[data-testid="plugins-store-row"][data-plugin="ntfy"]');
}

test("install from the store, then Update available and the §5.2 auto-update rule, on a local index", async ({ page }) => {
  test.setTimeout(240_000);
  const { request: api, cookies } = await srv.owner();
  await page.context().addCookies(cookies);
  await page.setViewportSize({ width: 1280, height: 800 });

  // seq 1: 1.0.0, verified. Install from Browse by keyboard, through the existing approval card.
  const v100 = pkg("1.0.0");
  expect(publish("1.0.0", v100, true)).toEqual({ seq: 1, versions: ["1.0.0"] });
  const s1 = await storeOf(api, true);
  expect([s1.stale, s1.offline ?? false, s1.autoUpdate]).toEqual([false, false, true]);
  expect(s1.plugins.map((p) => [p.id, p.latest.version, p.latest.badge, p.installed])).toEqual([["ntfy", "1.0.0", "verified", undefined]]);
  let row = await openBrowse(page);
  await expect(row.getByTestId("plugins-store-badge")).toHaveAttribute("data-badge", "verified");
  await check(page, "browse");
  await row.getByTestId("plugins-store-install").focus(); await page.keyboard.press("Enter");
  await expect(page.getByTestId("plugins-tab-installed")).toHaveAttribute("aria-selected", "true");
  const submit = page.getByTestId("plugins-approve-submit");
  await expect(page.getByTestId("plugins-approve")).toBeVisible();
  await expect(page.getByTestId("plugins-approve").getByTestId("plugins-badge")).toHaveAttribute("data-badge", "verified");
  await check(page, "approve card");
  await submit.focus(); await page.keyboard.press("Enter");
  await expect(page.getByTestId("plugins-approve")).toHaveCount(0);
  await expect.poll(async () => (await ntfyOf(api))?.version).toBe("1.0.0");
  // GET /api/plugins rows don't carry the record's source (§5 step 5 keeps it in state.json); the audit line says store.
  expect(await auditLines(api, "plugin.installed")).toContain("ntfy 1.0.0 verified store");
  expect(hits).toContain("/download/ntfy-v1.0.0/ntfy-1.0.0.orcieplugin");
  expect((await storeOf(api)).plugins[0]?.installed).toEqual({ version: "1.0.0", badge: "verified" });
  await check(page, "installed");

  // seq 2: 1.1.0, author-signed only. Update available, and nothing is installed (§5.2 rule 3: only Verified is automatic).
  const v110 = pkg("1.1.0");
  expect(publish("1.1.0", v110, false)).toEqual({ seq: 2, versions: ["1.1.0", "1.0.0"] });
  const s2 = await storeOf(api, true);
  expect(s2.plugins[0]?.update).toEqual({ version: "1.1.0", auto: false });
  expect((await ntfyOf(api))?.version).toBe("1.0.0");
  row = await openBrowse(page);
  await expect(row.getByTestId("plugins-store-installed")).toContainText("1.0.0");
  await expect(row).toContainText("Update available: version 1.1.0");
  await expect(row.getByTestId("plugins-store-update")).toHaveAccessibleDescription(/Update available: version 1\.1\.0/);
  await check(page, "update available, unverified");
  expect(await auditLines(api, "plugin.updated")).not.toContain("ntfy 1.1.0");

  // seq 3: the same 1.1.0 bytes, now counter-signed (§4.3). Every rule holds, so the server updates by itself.
  expect(publish("1.1.0", v110, true)).toEqual({ seq: 3, versions: ["1.1.0", "1.0.0"] });
  await storeOf(api, true);
  await expect.poll(async () => (await ntfyOf(api))?.version, { timeout: 30_000 }).toBe("1.1.0");
  expect(await auditLines(api, "plugin.updated")).toContain("ntfy 1.1.0 verified store auto");
  expect((await storeOf(api)).plugins[0]?.update).toBeUndefined();
  row = await openBrowse(page);
  await expect(row.getByTestId("plugins-store-installed")).toContainText("1.1.0");
  await expect(row.getByTestId("plugins-store-update")).toHaveCount(0);
  await check(page, "auto-updated");

  // seq 4: 1.2.0, verified, with a second host. moreGrants, so not automatic (rule 6); Update opens the card with the new grant.
  expect(publish("1.2.0", pkg("1.2.0", ["ntfy.sh", "api.ntfy.sh"]), true).versions).toEqual(["1.2.0", "1.1.0", "1.0.0"]);
  const s4 = await storeOf(api, true);
  expect(s4.plugins[0]?.update).toEqual({ version: "1.2.0", auto: false });
  expect((await ntfyOf(api))?.version).toBe("1.1.0");
  expect(await auditLines(api, "plugin.updated")).not.toContain("ntfy 1.2.0");
  row = await openBrowse(page);
  await expect(row).toContainText("Update available: version 1.2.0");
  await check(page, "update available, more grants");
  await row.getByTestId("plugins-store-update").focus(); await page.keyboard.press("Enter");
  await expect(page.getByTestId("plugins-update-confirm")).toBeVisible();
  await expect(page.locator('[data-testid="plugins-grant"][data-grant="net:api.ntfy.sh"]')).toBeVisible();
  await page.getByTestId("plugins-update-cancel").focus(); await page.keyboard.press("Enter");
  const kept = await ntfyOf(api);
  expect([kept?.version, kept?.grants.net]).toEqual(["1.1.0", ["ntfy.sh"]]);

  // seq 5: 2.0.0, verified, the same grants as 1.1.0. A major is never automatic (rule 5).
  expect(publish("2.0.0", pkg("2.0.0"), true).versions).toEqual(["2.0.0", "1.2.0", "1.1.0", "1.0.0"]);
  const s5 = await storeOf(api, true);
  expect(s5.plugins[0]?.update).toEqual({ version: "2.0.0", auto: false });
  expect((await ntfyOf(api))?.version).toBe("1.1.0");
  expect(await auditLines(api, "plugin.updated")).not.toContain("ntfy 2.0.0");
  expect((await auditLines(api, "plugin.updated")).match(/ auto/g)).toHaveLength(1);
  row = await openBrowse(page);
  await expect(row).toContainText("Update available: version 2.0.0");
  await expect(row.getByTestId("plugins-store-update")).toBeVisible();
  await check(page, "major at 1280");
  await page.setViewportSize({ width: 390, height: 800 });
  await check(page, "major at 390");
});
