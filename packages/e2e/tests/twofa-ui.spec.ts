import { spawn, type ChildProcess } from "node:child_process";
import { createHmac } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";

// Owner 2FA screens in a real browser (spec 04 section 2; web 28dc22f): enrolment with the QR code and recovery codes, the
// code screen, a recovery code, the fixed lockout text, and the lost-key message. Runs its own server with its own data
// folder and HOME, so enrolling never touches the suite's shared server.

const ROOT = path.resolve(__dirname, "../../..");
const freePort = () => new Promise<number>((res, rej) => { const s = net.createServer(); s.once("error", rej); s.listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); }); });
function base32(s: string): Buffer {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"; let bits = 0, v = 0; const out: number[] = [];
  for (const c of s.replace(/[\s=]+/g, "").toUpperCase()) { v = (v << 5) | A.indexOf(c); bits += 5; if (bits >= 8) { out.push((v >>> (bits - 8)) & 255); bits -= 8; } }
  return Buffer.from(out);
}
function totp(secret: string, ms: number): string {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(Math.floor(ms / 30_000)));
  const h = createHmac("sha1", base32(secret)).update(msg).digest(); const o = h[h.length - 1]! & 15;
  return String(((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000)).padStart(6, "0");
}

const s = { dir: "", home: "", port: 0, server: undefined as ChildProcess | undefined, offsetMs: 0 };
const base = () => `http://127.0.0.1:${s.port}`;
const token = () => fs.readFileSync(path.join(s.dir, "service-token"), "utf8").trim();
const now = () => Date.now() + s.offsetMs;
async function start() {
  try { fs.rmSync(path.join(s.dir, "service-token")); } catch { /* first start */ }
  s.server = spawn(process.execPath, ["--no-warnings", "packages/server/dist/main.js"], {
    cwd: ROOT, stdio: "ignore",
    env: { PATH: process.env.PATH, HOME: s.home, XDG_CONFIG_HOME: path.join(s.home, ".config"), ORCIE_TEST_LOGIN: "1", ORCIE_DATA_DIR: s.dir, ORCIE_PORT: String(s.port), ORCIE_HOST: "127.0.0.1", ORCIE_WEB_DIR: "apps/web/dist", ORCIE_WORKSPACE: "fe-2fa" },
  });
  await expect.poll(async () => (await fetch(`${base()}/api/health`).catch(() => undefined))?.status, { timeout: 20_000 }).toBe(200);
  await expect.poll(() => fs.existsSync(path.join(s.dir, "service-token"))).toBe(true);
  s.offsetMs = 0;
}
async function stop() { const p = s.server; s.server = undefined; if (!p || p.exitCode !== null) return; const gone = new Promise((r) => p.once("exit", r)); p.kill("SIGTERM"); await gone; }
async function advance(ms: number) {
  expect((await fetch(`${base()}/api/test/clock`, { method: "POST", headers: { authorization: `Bearer ${token()}`, "content-type": "application/json" }, body: JSON.stringify({ advanceMs: ms }) })).status).toBe(200);
  s.offsetMs += ms;
}
/** A new browser context signed in as the owner (a fresh session, so it has not passed 2FA yet). */
async function ownerPage(browser: Browser, width = 1280): Promise<Page> {
  const ctx = await browser.newContext({ viewport: { width, height: 844 } });
  const r = await ctx.request.post(`${base()}/api/test/login`, { data: { as: "owner" }, headers: { authorization: `Bearer ${token()}` } });
  expect(r.status()).toBe(200);
  const page = await ctx.newPage();
  await page.goto(base() + "/");
  return page;
}

test.describe.configure({ mode: "serial", timeout: 120_000 });
test.beforeAll(async () => { s.dir = fs.mkdtempSync(path.join(os.tmpdir(), "orcie-fe2fa-")); s.home = fs.mkdtempSync(path.join(os.tmpdir(), "orcie-fe2fa-home-")); s.port = await freePort(); await start(); });
test.afterAll(async () => { await stop(); for (const d of [s.dir, s.home]) if (d) fs.rmSync(d, { recursive: true, force: true }); });

let secret = ""; let recovery: string[] = [];

test("enrol from the sidebar: QR and key, a first code, recovery codes shown once, then the app", async ({ browser }) => {
  const page = await ownerPage(browser, 390);
  // Two-factor set-up is a named row in the sidebar's page list until it is on (spec 08), on a phone too.
  await page.getByTestId("twofa-setup").click();
  await expect(page).toHaveURL(/\/settings\/two-factor$/); // its own address
  await page.getByTestId("twofa-start").click();
  await expect(page.getByTestId("qr-code")).toBeVisible();
  await page.locator("details.secret summary").click();
  secret = ((await page.getByTestId("twofa-secret").textContent()) ?? "").replace(/\s/g, "");
  expect(secret).toMatch(/^[A-Z2-7]{16,64}$/);
  await page.getByTestId("twofa-code").fill(totp(secret, now()));
  await page.getByTestId("twofa-confirm").click();
  await expect(page.getByTestId("recovery-codes")).toBeVisible();
  recovery = await page.locator("[data-testid=recovery-codes] code").allTextContents();
  expect(recovery).toHaveLength(10);
  // QA #89: the codes cover the whole window, so nothing else on the page can be clicked until Continue.
  await expect(page.getByTestId("twofa-enroll")).toHaveClass(/\bcover\b/);
  const box = await page.getByTestId("twofa-enroll").boundingBox();
  expect(box).toMatchObject({ x: 0, y: 0, width: 390 });
  await expect(page.getByTestId("twofa-secret")).toHaveCount(0);
  await expect(page.getByTestId("twofa-done")).toBeDisabled();
  await page.getByTestId("recovery-saved").check();
  await page.getByTestId("twofa-done").click();
  await expect(page.getByTestId("conversation-list")).toBeVisible();
  await expect(page.getByTestId("twofa-setup")).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
  await advance(30_000); // the confirm step is used up
  await page.context().close();
});

test("a new session gets the code screen; a wrong code says so, a right one opens the app and can send", async ({ browser }) => {
  const page = await ownerPage(browser);
  await expect(page.getByTestId("twofa-verify")).toBeVisible();
  await expect(page.getByTestId("conversation-list")).toHaveCount(0);
  await page.getByTestId("twofa-code").fill("000000");
  await page.getByTestId("twofa-submit").click();
  await expect(page.getByTestId("twofa-error")).toContainText("didn't work");
  await page.getByTestId("twofa-code").fill(totp(secret, now()));
  await page.getByTestId("twofa-submit").click();
  await expect(page.getByTestId("conversation-list")).toBeVisible();
  await page.getByTestId("conversation-item").first().click();
  await page.getByTestId("composer-input").fill("after the second factor");
  await page.getByTestId("composer-send").click();
  await expect(page.getByText("after the second factor").first()).toBeVisible();
  await advance(30_000);
  await page.context().close();
});

test("a recovery code opens the app once; the low-codes notice is not shown with 9 left", async ({ browser }) => {
  const page = await ownerPage(browser);
  await page.getByTestId("twofa-switch").click();
  await page.getByTestId("twofa-recovery").fill(recovery[0]!);
  await page.getByTestId("twofa-submit").click();
  await expect(page.getByTestId("conversation-list")).toBeVisible();
  await expect(page.getByTestId("recovery-low")).toHaveCount(0);
  await page.context().close();
  const again = await ownerPage(browser);
  await again.getByTestId("twofa-switch").click();
  await again.getByTestId("twofa-recovery").fill(recovery[0]!);
  await again.getByTestId("twofa-submit").click();
  await expect(again.getByTestId("twofa-error"), "a spent recovery code is refused").toBeVisible();
  await again.context().close();
});

test("too many wrong codes show the fixed lockout text, with no countdown", async ({ browser }) => {
  await advance(16 * 60_000); // clear the failures of the tests above
  const page = await ownerPage(browser, 390);
  for (let i = 0; i < 6; i++) {
    await page.getByTestId("twofa-code").fill(String(100000 + i));
    await page.getByTestId("twofa-submit").click();
    await expect(page.getByTestId("twofa-error")).toBeVisible();
  }
  await expect(page.getByTestId("twofa-error")).toHaveText("Too many attempts. Try again later.");
  await expect(page.getByTestId("twofa-verify")).not.toContainText(/\d+\s*(s|sec|second|min|minute)/i);
  await page.context().close();
});

test("a lost key file shows the reset instruction and keeps the app shut", async ({ browser }) => {
  await stop();
  const cfg = path.join(s.home, ".config");
  const key = fs.readdirSync(cfg, { recursive: true }).map(String).find((f) => f.endsWith("server.key"))!;
  fs.rmSync(path.join(cfg, key));
  await start();
  const page = await ownerPage(browser);
  await page.getByTestId("twofa-code").fill(totp(secret, now()));
  await page.getByTestId("twofa-submit").click();
  await expect(page.getByTestId("twofa-error")).toContainText("orcie 2fa-reset");
  await expect(page.getByTestId("conversation-list")).toHaveCount(0);
  await page.context().close();
});
