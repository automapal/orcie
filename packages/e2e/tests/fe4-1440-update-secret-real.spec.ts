import { createHash, createPublicKey, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { pluginAuthorMessage } from "@orcie/contract";
import { ownServer } from "./own-server";

// #1440 / 1518 [automapal-orcie-fe-4]: updating a plugin to a version that adds a secret, on the real routes with no mocks. A server
// of its own (uploads need an owner who passed 2FA). The packages are built and author-signed here (the same key for both, so the
// update keeps the pinned author; the update card never sends acceptUnsigned). Install 1.0.0, update to 1.1.0, which adds
// ACME_WEBHOOK_SECRET: tick it, type the value, confirm. Then Settings and GET /api/plugins show it as set, and the value is nowhere
// in the page, its storage or the API answer. In English at 1280 and 简体中文 at 390.
test.use({ bypassCSP: true, reducedMotion: "reduce" });
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

const ID = "acme-chat";
const TOKEN = "canary-e2e-tok-41b9";
const CANARY = "canary-e2e-hook-5e2a";
const base = {
  id: ID, name: "Acme Chat", version: "1.0.0", author: "Acme", orcieApi: "^1", entry: "dist/main.js", runtime: "node20",
  ports: { notify: [{ id: "dm", label: "Acme DM", link: true }] }, net: ["api.acme.example"],
  secrets: [{ name: "ACME_TOKEN", label: "Bot token", hosts: ["api.acme.example"] }],
};
const next = { ...base, version: "1.1.0", secrets: [...base.secrets, { name: "ACME_WEBHOOK_SECRET", label: "Webhook signing secret", hosts: ["api.acme.example"] }] };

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
function pkg(manifest: typeof base, key: KeyObject) {
  const bytes = tar([["orcie-plugin.json", JSON.stringify(manifest)], ["dist/", null], ["dist/main.js", "export {};\n"]]);
  const digest = createHash("sha256").update(bytes).digest("hex");
  const sig = sign(null, Buffer.from(pluginAuthorMessage(manifest.id, manifest.version, digest)), key).toString("base64url");
  const pub = (createPublicKey(key).export({ format: "jwk" }) as { x: string }).x;
  return {
    file: { name: `${manifest.id}-${manifest.version}.orcieplugin`, mimeType: "application/x-tar", buffer: bytes },
    sig: { name: `${manifest.id}-${manifest.version}.sig`, mimeType: "application/octet-stream", buffer: Buffer.from(`${JSON.stringify({ v: 1, author: { key: pub, sig } })}\n`) },
  };
}

for (const [w, h, zh] of [[1280, 800, false], [390, 844, true]] as const) {
  const at = `at ${w}${zh ? " in 简体中文" : " in English"}`;
  const srv = ownServer(`qa-fe4-1440-upd-${zh ? "zh" : "en"}-${w}`);
  test.describe(`#1440 update adds a secret ${at}`, () => {
    test.beforeAll(async () => { await srv.setup(); });
    test.afterAll(async () => { await srv.teardown(); });

    test(`tick the new secret, type it, confirm; Settings and GET /api/plugins say set ${at}`, async ({ page }) => {
      const { privateKey } = generateKeyPairSync("ed25519");
      const v1 = pkg(base, privateKey); const v2 = pkg(next, privateKey);
      const { cookies } = await srv.owner();
      await page.context().addCookies(cookies);
      await page.setViewportSize({ width: w, height: h });
      if (zh) await page.addInitScript(() => { try { localStorage.setItem("orcie.locale", "zh-CN"); } catch { /* none */ } });
      await page.goto(`${srv.base()}/settings/connectors`);

      // Install 1.0.0 (author-signed: no unsigned tick).
      await page.getByTestId("plugins-install").click();
      await page.getByTestId("plugins-install-file").setInputFiles(v1.file);
      await page.getByTestId("plugins-install-sig").setInputFiles(v1.sig);
      await page.getByTestId("plugins-install-check").click();
      await expect(page.getByTestId("plugins-approve")).toBeVisible();
      await expect(page.getByTestId("plugins-badge")).toHaveAttribute("data-badge", "unverified");
      await page.getByTestId("plugins-approve").locator("[data-secret=ACME_TOKEN]").fill(TOKEN);
      await page.getByTestId("plugins-approve-submit").click();
      const row = page.locator(`[data-testid=plugins-row][data-plugin="${ID}"]`);
      await expect(row).toBeVisible();
      // #6719: an enabled plugin with no supervisor status (this server runs none) is shown as starting, not running.
      await expect(row.getByTestId("plugins-state")).toHaveAttribute("data-state", "starting");

      // Update to 1.1.0: it asks for one more secret; it is ticked, its field shows, the old one's does not.
      await row.getByTestId("plugins-update").click();
      const card = row.getByTestId("plugins-install-card");
      await card.getByTestId("plugins-install-file").setInputFiles(v2.file);
      await card.getByTestId("plugins-install-sig").setInputFiles(v2.sig);
      await card.getByTestId("plugins-install-check").click();
      await expect(card).toContainText(zh ? "此版本请求的权限比已安装版本多" : "This version asks for more than the one installed");
      const tick = card.locator('[data-grant="secret:ACME_WEBHOOK_SECRET"]');
      await tick.check();
      await expect(tick).toBeChecked();
      await expect(card.locator("[data-secret=ACME_TOKEN]")).toHaveCount(0);
      await card.locator("[data-secret=ACME_WEBHOOK_SECRET]").fill(CANARY);
      expect(await overflow(page)).toBe(0);
      await card.getByTestId("plugins-update-confirm").click();
      await expect(card).toHaveCount(0);
      // The row moves to 1.1.0 and stays starting; the "updated" note waits for running, so there is none here.
      await expect(row).toContainText("1.1.0");
      await expect(row.getByTestId("plugins-state")).toHaveAttribute("data-state", "starting");

      // After a reload, Settings shows both secrets as set.
      await page.reload();
      await row.getByTestId("plugins-settings").click();
      for (const name of ["ACME_WEBHOOK_SECRET", "ACME_TOKEN"]) {
        const state = row.locator(`[data-testid=plugins-secret][data-secret=${name}]`).getByTestId("plugins-secret-state");
        await expect(state).toHaveAttribute("data-set", "true");
        await expect(state).not.toHaveText(zh ? "未设置" : "Not set");
      }
      expect(await overflow(page)).toBe(0);
      await page.screenshot({ path: test.info().outputPath(`update-secret-${w}${zh ? "-zh" : ""}.png`), fullPage: true });

      // GET /api/plugins says the same, with the new version, and never the values.
      const res = await page.request.get(`${srv.base()}/api/plugins`);
      expect(res.status()).toBe(200);
      const text = await res.text();
      expect(text.includes(CANARY) || text.includes(TOKEN)).toBe(false);
      const plugin = (JSON.parse(text) as { plugins: { id: string; version: string; state: string; slots: { name: string; set: boolean }[] }[] }).plugins.find((p) => p.id === ID);
      expect(plugin?.version).toBe("1.1.0");
      expect(plugin?.state).toBe("starting");
      expect(plugin?.slots.find((s) => s.name === "ACME_WEBHOOK_SECRET")?.set).toBe(true);
      expect(plugin?.slots.find((s) => s.name === "ACME_TOKEN")?.set).toBe(true);

      // The values went to the server once; nothing in the page or its storage still holds them.
      const traces = await page.evaluate((vals) => {
        const has = (s: string) => vals.some((v) => s.includes(v));
        const store = (s: Storage) => Object.keys(s).map((k) => `${k}=${s.getItem(k)}`).join("\n");
        return { html: has(document.documentElement.outerHTML), inputs: has([...document.querySelectorAll("input")].map((i) => i.value).join("\n")),
          local: has(store(localStorage)), session: has(store(sessionStorage)), url: has(location.href) };
      }, [CANARY, TOKEN]);
      expect(traces).toEqual({ html: false, inputs: false, local: false, session: false, url: false });
    });
  });
}
