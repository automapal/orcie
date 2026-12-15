import { spawn, type ChildProcess } from "node:child_process";
import { createHmac } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";

// QA, D49 (PR #23 on #21): the Settings sign-in with a ChatGPT account, end to end in a real browser. Runs its own server
// (test login, its own data folder and HOME) with ORCIE_TEST_OPENAI_ISSUER pointing at a fake OpenAI on loopback, so the
// device-code calls, the exchange and the refresh never leave this machine. The link the page shows must still be OpenAI's own.
//   1. Start, code masked and never in browser storage, OpenAI's link, the fake finishes, the row says signed in, no token on the page.
//   2. After a reload the start gets 409 and "Start over" works; another device's session gets the other-device message.

const ROOT = path.resolve(__dirname, "../../..");
const LINK = "https://auth.openai.com/codex/device";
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

// The fake OpenAI: each start hands out a new code; the token poll answers 403 (still waiting) until `release`.
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
const ACCESS = `eyJhbGciOiJub25lIn0.${b64({ exp: Math.floor(Date.now() / 1000) + 3600, "https://api.openai.com/auth": { chatgpt_account_id: "acct_e2e_qa" } })}.e2esig0123456789`;
const REFRESH = "rt_e2e_qa_refresh_0123456789";
const fake = { server: undefined as http.Server | undefined, port: 0, release: false, codes: [] as string[], calls: [] as string[] };
function startFake(): Promise<void> {
  fake.server = http.createServer((req, res) => {
    let body = ""; req.on("data", (c) => (body += c));
    req.on("end", () => {
      const p = req.url ?? ""; fake.calls.push(p);
      const json = (o: unknown, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
      if (req.method !== "POST") return json({}, 405);
      if (p === "/api/accounts/deviceauth/usercode") {
        const code = `QA${String(fake.codes.length).padStart(2, "0")}-E2E${fake.codes.length}`;
        fake.codes.push(code);
        return json({ device_auth_id: `dev_e2e_${fake.codes.length}`, user_code: code, interval: "0" });
      }
      if (p === "/api/accounts/deviceauth/token") return fake.release ? json({ authorization_code: "ac_e2e", code_challenge: "x", code_verifier: "v".repeat(43) }) : json({}, 403);
      if (p === "/oauth/token") return json({ access_token: ACCESS, refresh_token: REFRESH, id_token: ACCESS });
      return json({}, 404);
    });
  });
  return new Promise((r) => fake.server!.listen(0, "127.0.0.1", () => { fake.port = (fake.server!.address() as net.AddressInfo).port; r(); }));
}

const s = { dir: "", home: "", port: 0, server: undefined as ChildProcess | undefined, offsetMs: 0 };
const base = () => `http://127.0.0.1:${s.port}`;
const token = () => fs.readFileSync(path.join(s.dir, "service-token"), "utf8").trim();
const now = () => Date.now() + s.offsetMs;
async function start() {
  s.server = spawn(process.execPath, ["--no-warnings", "packages/server/dist/main.js"], {
    cwd: ROOT, stdio: "ignore",
    env: { PATH: process.env.PATH, HOME: s.home, XDG_CONFIG_HOME: path.join(s.home, ".config"), ORCIE_TEST_LOGIN: "1", ORCIE_DATA_DIR: s.dir, ORCIE_PORT: String(s.port), ORCIE_HOST: "127.0.0.1", ORCIE_WEB_DIR: "apps/web/dist", ORCIE_WORKSPACE: "qa-signin", ORCIE_TEST_OPENAI_ISSUER: `http://127.0.0.1:${fake.port}` },
  });
  await expect.poll(async () => (await fetch(`${base()}/api/health`).catch(() => undefined))?.status, { timeout: 20_000 }).toBe(200);
  await expect.poll(() => fs.existsSync(path.join(s.dir, "service-token"))).toBe(true);
}
async function stop() { const p = s.server; s.server = undefined; if (!p || p.exitCode !== null) return; const gone = new Promise((r) => p.once("exit", r)); p.kill("SIGTERM"); await gone; }
async function advance(ms: number) {
  expect((await fetch(`${base()}/api/test/clock`, { method: "POST", headers: { authorization: `Bearer ${token()}`, "content-type": "application/json" }, body: JSON.stringify({ advanceMs: ms }) })).status).toBe(200);
  s.offsetMs += ms;
}

let secret = "";
/** A new browser context signed in as the owner with 2FA passed (enrolled on the first call), on the Settings page. */
async function ownerOnSettings(browser: Browser): Promise<Page> {
  // The project's own viewport: desktop (1280) and phone (390), where the masked code has to stay on one line.
  const viewport = test.info().project.use.viewport ?? { width: 1280, height: 844 };
  const ctx = await browser.newContext({ viewport });
  expect((await ctx.request.post(`${base()}/api/test/login`, { data: { as: "owner" }, headers: { authorization: `Bearer ${token()}` } })).status()).toBe(200);
  const csrf = async () => ((await (await ctx.request.get(`${base()}/api/session`)).json()) as { csrfToken: string }).csrfToken;
  const h = { "x-csrf-token": await csrf() };
  if (!secret) {
    const e = await ctx.request.post(`${base()}/api/2fa/enroll`, { data: {}, headers: h });
    expect(e.status()).toBe(200);
    secret = ((await e.json()) as { secret: string }).secret;
    expect((await ctx.request.post(`${base()}/api/2fa/confirm`, { data: { code: totp(secret, now()) }, headers: h })).status()).toBeLessThan(300);
  } else {
    expect((await ctx.request.post(`${base()}/api/2fa/verify`, { data: { code: totp(secret, now()) }, headers: h })).status()).toBeLessThan(300);
  }
  await advance(30_000); // each code step is used once
  const page = await ctx.newPage();
  await page.goto(base() + "/settings/providers");
  await expect(page.getByTestId("providers-section")).toBeVisible();
  return page;
}
/** Everything the page keeps in browser storage and cookies, as one string. */
const storage = (page: Page) => page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie]));

test.describe.configure({ mode: "serial", timeout: 120_000 });
test.beforeAll(async () => {
  await startFake();
  s.dir = fs.mkdtempSync(path.join(os.tmpdir(), "orcie-qa-signin-")); s.home = fs.mkdtempSync(path.join(os.tmpdir(), "orcie-qa-signin-home-"));
  s.port = await freePort(); await start();
});
test.afterAll(async () => { await stop(); fake.server?.close(); for (const d of [s.dir, s.home]) if (d) fs.rmSync(d, { recursive: true, force: true }); });

test("sign in with ChatGPT from Settings: masked code, OpenAI's link, signed in when OpenAI says so, no secret on the page", async ({ browser }) => {
  fake.release = false;
  const page = await ownerOnSettings(browser);
  await expect(page.getByTestId("provider-state-openai")).toContainText("Not signed in");
  await page.getByTestId("provider-signin-openai").click();

  await expect(page.getByTestId("provider-signin-flow-openai")).toBeVisible();
  const code = fake.codes.at(-1)!;
  await expect(page.getByTestId("provider-signin-code-openai")).not.toContainText(code); // masked until Show
  // Phone and desktop: the masked code sits on one line and the page doesn't scroll sideways.
  expect(await page.getByTestId("provider-signin-code-openai").evaluate((el) => el.getClientRects().length)).toBe(1); // an inline box that wraps has 2+
  expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
  expect(await page.getByTestId("provider-signin-link-openai").getAttribute("href")).toBe(LINK); // never the test issuer
  expect(await page.getByTestId("provider-signin-link-openai").getAttribute("rel")).toContain("noreferrer");
  await expect(page.getByTestId("provider-signin-flow-openai")).toContainText("OpenAI then asks for a code: paste it there");
  await page.getByTestId("provider-signin-flow-openai").screenshot({ path: test.info().outputPath("openai-card.png") });
  await page.getByTestId("provider-signin-show-openai").click();
  await expect(page.getByTestId("provider-signin-code-openai")).toHaveText(code);
  await page.getByTestId("provider-signin-show-openai").click();
  await expect(page.getByTestId("provider-signin-code-openai")).not.toContainText(code);
  expect(await storage(page)).not.toContain(code);

  fake.release = true;
  await expect(page.getByTestId("provider-state-openai")).toContainText("Signed in with ChatGPT", { timeout: 20_000 });
  await expect(page.getByTestId("provider-signin-flow-openai")).toHaveCount(0); // the code is gone with the flow
  const html = await page.content();
  for (const secretText of [code, ACCESS, REFRESH, "acct_e2e_qa"]) expect(html).not.toContain(secretText);
  expect(await storage(page)).not.toContain(code);
  const list = await (await page.context().request.get(`${base()}/api/providers`)).text();
  for (const secretText of [ACCESS, REFRESH, "acct_e2e_qa"]) expect(list).not.toContain(secretText);
  // Every outbound call went to the fake issuer, never further (the server has no other OpenAI address in test).
  expect(new Set(fake.calls)).toEqual(new Set(["/api/accounts/deviceauth/usercode", "/api/accounts/deviceauth/token", "/oauth/token"]));

  // Sign out again, so the next case starts from "Not signed in".
  await page.getByTestId("provider-signout-openai").click();
  await expect(page.getByTestId("provider-signout-ask-openai")).toContainText("Sign out of OpenAI?");
  await page.getByTestId("provider-signout-confirm-openai").click();
  await expect(page.getByTestId("provider-state-openai")).toContainText("Not signed in");
  await page.context().close();
});

test("after a reload, Start over replaces the waiting sign-in; another device's session is told it's waiting elsewhere", async ({ browser }) => {
  fake.release = false;
  const page = await ownerOnSettings(browser);
  await page.getByTestId("provider-signin-openai").click();
  await expect(page.getByTestId("provider-signin-flow-openai")).toBeVisible();
  const first = fake.codes.at(-1)!;

  // The reload loses the flow id. Leaving the page may cancel the old flow on its way out; force the 409 case by starting
  // a flow from this session through the API if the unload cancel got there first.
  await page.reload();
  await expect(page.getByTestId("providers-section")).toBeVisible();
  await page.getByTestId("provider-signin-openai").click();
  const pending = page.getByTestId("provider-signin-pending-openai");
  const flow = page.getByTestId("provider-signin-flow-openai");
  await expect(pending.or(flow)).toBeVisible();
  if (await flow.isVisible()) {
    // The unload cancel won the race: reload again while this new flow waits, without leaving through React's unmount.
    await page.goto("about:blank", { waitUntil: "commit" }).catch(() => undefined);
    await page.goto(base() + "/settings/providers");
    await page.getByTestId("provider-signin-openai").click();
  }
  await expect(pending).toBeVisible();
  await expect(page.getByTestId("provider-signin-code-openai")).toHaveCount(0); // a 409 shows no code

  const before = fake.codes.length;
  await page.getByTestId("provider-signin-restart-openai").click();
  await expect(flow).toBeVisible();
  expect(fake.codes.length).toBe(before + 1);
  await page.getByTestId("provider-signin-show-openai").click();
  await expect(page.getByTestId("provider-signin-code-openai")).toHaveText(fake.codes.at(-1)!);
  expect(fake.codes.at(-1)).not.toBe(first);

  // The same owner on another device: its start gets 409, and Start over can't end this session's flow.
  const other = await ownerOnSettings(browser);
  await other.getByTestId("provider-signin-openai").click();
  await expect(other.getByTestId("provider-signin-pending-openai")).toBeVisible();
  await other.getByTestId("provider-signin-restart-openai").click();
  await expect(other.getByTestId("provider-signin-error-openai")).toContainText("another device");
  await expect(flow).toBeVisible(); // still waiting on the first device

  await page.getByTestId("provider-signin-cancel-openai").click();
  await expect(flow).toHaveCount(0);
  await other.context().close();
  await page.context().close();
});
