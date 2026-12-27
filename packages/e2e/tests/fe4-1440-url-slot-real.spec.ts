import { readFileSync } from "node:fs";
import { createHash, createPublicKey, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { pluginAuthorMessage } from "@orcie/contract";
import { CSRF } from "./helpers";
import { ownServer } from "./own-server";

// #1440 [automapal-orcie-fe-4]: a `"url": true` secret slot on the real routes, with no mocks. A server of its own (uploads need an
// owner who passed 2FA) and a package built and author-signed here, with one URL slot. At install the owner types the URL into the
// approval form; the server checks it (checkUrlSlot, the lookup included) and a refused URL is answered 400 url_refused {field, reason}
// with nothing stored. Settings then shows only the approved host, never the URL. A bad URL put from Settings, or straight to
// PUT /api/plugins/:id/secrets/:name, is refused the same way and leaves the stored URL as it was. The canary URL never shows up
// in the HTML, storage, history or the address bar. In English at 1280 and 简体中文 at 390.
//
// Hosts: the good URL is on example.com, which must resolve to public addresses (the server's real lookup); the refused one ends in
// `.invalid` (RFC 6761, never resolves: reason `unreachable`), which the form's own syntax check lets through to the server.
// Copy comes from apps/web/src/i18n (the url-slot keys arrive with PR 1529).
test.use({ bypassCSP: true, reducedMotion: "reduce" });

const ID = "hook-notice";
const SLOT = { name: "HOOK_URL", label: "Incoming webhook", url: true as const };
const HOST = "example.com";
const URL_OK = `https://${HOST}/canary-e2e-url-5f3a/hooks?key=canary-e2e-q-9d40`;
const URL_GONE = "https://canary-e2e-url-7c1d.invalid/hooks";
const URL_NEW = `https://www.${HOST}/canary-e2e-url-new-2b61`;
const CANARY = /canary-e2e/;
const manifest = {
  id: ID, name: "Hook notices", version: "1.0.0", author: "Acme", orcieApi: "^1", entry: "dist/main.js", runtime: "node20",
  ports: { notify: [{ id: "post", label: "Webhook" }] }, net: [] as string[], secrets: [SLOT],
};
// Refused by the server before any lookup; the last one passes syntax and fails the lookup.
const API_BADS: [string, string][] = [
  ["http://example.com/canary-e2e-b1", "not_https"],
  ["https://example.com:8443/canary-e2e-b2", "bad_port"],
  ["https://u:p@example.com/canary-e2e-b3", "userinfo"],
  ["https://example.com/canary-e2e-b4#x", "fragment"],
  ["https://10.0.0.1/canary-e2e-b5", "ip_literal"],
  ["https://localhost/canary-e2e-b6", "host_invalid"],
  ["canary-e2e-b7", "bad_url"],
  [URL_GONE, "unreachable"],
];

const dict = (zh: boolean) => JSON.parse(readFileSync(`${__dirname}/../../../apps/web/src/i18n/${zh ? "zh-CN" : "en"}.json`, "utf8")) as Record<string, string>;
const words = (d: Record<string, string>) => (key: string, v: Record<string, string> = {}) => {
  const s = d[key];
  if (s === undefined) throw new Error(`no i18n key ${key} (the url-slot copy lands with PR 1529)`);
  return s.replace(/\{(\w+)\}/g, (_, k: string) => v[k] ?? `{${k}}`);
};

// A minimal ustar archive: the manifest, dist/ and its entry.
function tar(files: [string, string | null][]): Buffer {
  const enc = new TextEncoder(); const parts: Uint8Array[] = [];
  const header = (name: string, size: number, type: string) => {
    const h = new Uint8Array(512); const put = (off: number, s: string) => h.set(enc.encode(s), off);
    const oct = (n: number, len: number) => n.toString(8).padStart(len - 1, "0");
    put(0, name); put(100, oct(0o644, 8)); put(108, oct(0, 8)); put(116, oct(0, 8)); put(124, oct(size, 12)); put(136, oct(0, 12));
    h[156] = type.charCodeAt(0); put(257, "ustar"); put(263, "00");
    for (let i = 148; i < 156; i++) h[i] = 0x20;
    let sum = 0; for (const x of h) sum += x; put(148, `${oct(sum, 7)}\0`);
    return h;
  };
  for (const [name, body] of files) {
    if (body === null) { parts.push(header(name, 0, "5")); continue; }
    const b = enc.encode(body); parts.push(header(name, b.length, "0"), b);
    if (b.length % 512) parts.push(new Uint8Array(512 - (b.length % 512)));
  }
  parts.push(new Uint8Array(1024));
  return Buffer.concat(parts);
}
function pkg(m: typeof manifest, key: KeyObject) {
  const bytes = tar([["orcie-plugin.json", JSON.stringify(m)], ["dist/", null], ["dist/main.js", "export {};\n"]]);
  const digest = createHash("sha256").update(bytes).digest("hex");
  const sig = sign(null, Buffer.from(pluginAuthorMessage(m.id, m.version, digest)), key).toString("base64url");
  const pub = (createPublicKey(key).export({ format: "jwk" }) as { x: string }).x;
  return {
    file: { name: `${m.id}-${m.version}.orcieplugin`, mimeType: "application/x-tar", buffer: bytes },
    sig: { name: `${m.id}-${m.version}.sig`, mimeType: "application/octet-stream", buffer: Buffer.from(`${JSON.stringify({ v: 1, author: { key: pub, sig } })}\n`) },
  };
}

type Slot = { name: string; url?: boolean; set: boolean; urlHost?: string };
type Row = { id: string; state: string; slots: Slot[] };
/** GET /api/plugins: the plugin's row (or none), checked to hold no canary. */
async function rowOf(request: APIRequestContext): Promise<Row | undefined> {
  const res = await request.get("/api/plugins");
  expect(res.status()).toBe(200);
  const text = await res.text();
  expect(text, "GET /api/plugins carries a URL").not.toMatch(CANARY);
  return (JSON.parse(text) as { plugins: Row[] }).plugins.find((p) => p.id === ID);
}
/** The URL is nowhere in the page, its storage, history or the address bar; with `fields`, not in any input either. */
async function noTraces(page: Page, what: string, fields = true) {
  const t = await page.evaluate(() => {
    const store = (s: Storage) => Object.keys(s).map((k) => `${k}=${s.getItem(k)}`).join("\n");
    return {
      html: document.documentElement.outerHTML, local: store(localStorage), session: store(sessionStorage),
      history: JSON.stringify(history.state ?? null), href: location.href,
      inputs: [...document.querySelectorAll("input")].map((i) => i.value).join("\n"),
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
  for (const k of ["html", "local", "session", "history", "href"] as const) expect(t[k], `${what}: ${k}`).not.toMatch(CANARY);
  if (fields) expect(t.inputs, `${what}: inputs`).not.toMatch(CANARY);
  expect(t.overflow, `${what}: overflow`).toBe(0);
}

for (const [w, h, zh] of [[1280, 800, false], [390, 844, true]] as const) {
  const at = `at ${w}${zh ? " in 简体中文" : " in English"}`;
  const tr = words(dict(zh));
  const label = { label: SLOT.label, secret: SLOT.name };
  const srv = ownServer(`qa-fe4-1440-url-${zh ? "zh" : "en"}-${w}`);
  test.describe(`#1440 url:true slot ${at}`, () => {
    test.beforeAll(async () => { await srv.setup(); });
    test.afterAll(async () => { await srv.teardown(); });

    test(`approve with a URL; Settings shows only its host; bad URLs are refused and store nothing ${at}`, async ({ page }) => {
      const { privateKey } = generateKeyPairSync("ed25519");
      const v1 = pkg(manifest, privateKey);
      const { request, csrf, cookies } = await srv.owner();
      await page.context().addCookies(cookies);
      await page.setViewportSize({ width: w, height: h });
      if (zh) await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
      await page.goto(`${srv.base()}/settings/connectors`);

      // Install: the approval form asks for the URL.
      await page.getByTestId("plugins-install").click();
      await page.getByTestId("plugins-install-file").setInputFiles(v1.file);
      await page.getByTestId("plugins-install-sig").setInputFiles(v1.sig);
      await page.getByTestId("plugins-install-check").click();
      const form = page.getByTestId("plugins-approve");
      await expect(form).toBeVisible();
      const field = form.locator(`[data-testid=plugins-secret-input][data-secret=${SLOT.name}]`);
      await expect(field).toHaveAttribute("data-url", "true");
      await expect(form.locator(`label:has([data-secret=${SLOT.name}])`)).toContainText(SLOT.label);

      // A URL that passes the form's check but not the server's: 400 url_refused {field, reason}, shown in words; nothing installed.
      await field.fill(URL_GONE);
      const refused = page.waitForResponse((r) => r.url().endsWith(`/api/plugins/${ID}/approve`));
      await form.getByTestId("plugins-approve-submit").click();
      const no = await refused;
      expect(no.status()).toBe(400);
      expect(await no.json()).toMatchObject({ code: "url_refused", field: SLOT.name, reason: "unreachable" });
      await expect(page.getByTestId("plugins-install-error")).toHaveText(tr("plugins.url.refused", { label: SLOT.label, reason: tr("plugins.url.reason.unreachable") }));
      // The upload stays pending (listed as unapproved); nothing was granted or stored.
      const held = await rowOf(request);
      expect(held?.state, "a refused approve approved the plugin").toBe("unapproved");
      expect(held?.slots.find((s) => s.name === SLOT.name)).toMatchObject({ set: false });
      expect(held?.slots.find((s) => s.name === SLOT.name)?.urlHost).toBeUndefined();
      await noTraces(page, "approve refused", false);

      // The good URL: the form names its host, approve installs the plugin, and the field is emptied.
      await field.fill(URL_OK);
      await expect(form.getByTestId("plugins-url-host")).toHaveAttribute("data-host", HOST);
      await form.getByTestId("plugins-approve-submit").click();
      const row = page.locator(`[data-testid=plugins-row][data-plugin="${ID}"]`);
      await expect(row).toBeVisible();
      await noTraces(page, "approved");
      const slot0 = (await rowOf(request))?.slots.find((s) => s.name === SLOT.name);
      expect(slot0).toMatchObject({ url: true, set: true, urlHost: HOST });

      // After a reload, Settings shows only the approved host.
      await page.reload();
      await row.getByTestId("plugins-settings").click();
      const box = row.locator(`[data-testid=plugins-secret][data-secret=${SLOT.name}]`);
      const hostLine = box.getByTestId("plugins-secret-url-host");
      await expect(hostLine).toHaveAttribute("data-host", HOST);
      await expect(hostLine).toHaveText(tr("plugins.secret.urlHost", { host: HOST }));
      await expect(box.getByTestId("plugins-secret-input")).toHaveValue("");
      await noTraces(page, "settings");
      await page.screenshot({ path: test.info().outputPath(`url-slot-settings-${w}${zh ? "-zh" : ""}.png`), fullPage: true });

      // Settings, a URL the server refuses: the note says why, the stored host stays.
      const input = box.getByTestId("plugins-secret-input");
      await input.fill(URL_GONE);
      const put = page.waitForResponse((r) => r.url().endsWith(`/api/plugins/${ID}/secrets/${SLOT.name}`) && r.request().method() === "PUT");
      await box.getByTestId("plugins-secret-save").click();
      const putNo = await put;
      expect(putNo.status()).toBe(400);
      expect(await putNo.json()).toMatchObject({ code: "url_refused", field: SLOT.name, reason: "unreachable" });
      expect(putNo.request().url()).not.toMatch(CANARY);
      await expect(page.getByTestId("plugins-note")).toHaveText(tr("plugins.url.refused", { label: SLOT.label, reason: tr("plugins.url.reason.unreachable") }));
      await expect(hostLine).toHaveAttribute("data-host", HOST);
      await noTraces(page, "settings refused", false);

      // Straight to the route: every bad URL is 400 url_refused {field, reason} with no URL in the answer, and nothing changes.
      for (const [bad, reason] of API_BADS) {
        const r = await request.put(`/api/plugins/${ID}/secrets/${SLOT.name}`, { data: { value: bad }, headers: { [CSRF]: csrf } });
        expect(r.status(), `${reason}: status`).toBe(400);
        const text = await r.text();
        expect(text, `${reason}: answer carries the URL`).not.toMatch(CANARY);
        expect(JSON.parse(text), reason).toMatchObject({ code: "url_refused", field: SLOT.name, reason });
      }
      expect((await rowOf(request))?.slots.find((s) => s.name === SLOT.name)).toMatchObject({ set: true, urlHost: HOST });

      // A new host from Settings is held for approval: 202 {held: true}, the held note names the new host, nothing is saved,
      // and the URL is not shown back. After a reload the approved host is still the old one. (#1533 follow-up [automapal-orcie-fe-4])
      await input.fill(URL_NEW);
      const put2 = page.waitForResponse((r) => r.url().endsWith(`/api/plugins/${ID}/secrets/${SLOT.name}`) && r.request().method() === "PUT");
      await box.getByTestId("plugins-secret-save").click();
      const heldPut = await put2;
      expect(heldPut.status()).toBe(202);
      const heldBody = await heldPut.text();
      expect(heldBody).not.toMatch(CANARY);
      expect(JSON.parse(heldBody)).toEqual({ held: true });
      await expect(page.getByTestId("plugins-note")).toHaveText(tr("plugins.secret.held", { host: `www.${HOST}` }));
      await expect(input).toHaveValue("");
      expect((await rowOf(request))?.slots.find((s) => s.name === SLOT.name)).toMatchObject({ set: true, urlHost: HOST });
      await page.reload();
      await expect(page.getByTestId("plugins-note")).toHaveCount(0);
      await row.getByTestId("plugins-settings").click();
      await expect(hostLine).toHaveAttribute("data-host", HOST);
      await noTraces(page, "after reload");
      await rowOf(request);
    });
  });
}
