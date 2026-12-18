// The cloud pages' look (owner, 2026-12-18) in a real Chromium: /signin, /signin/email, /link and the sign-in confirmation,
// at 1280 and 390, light and dark, English and Simplified Chinese. Checks what a person would notice (nothing wider than
// the phone, buttons a thumb can hit, Google's button with its mark) and saves a screenshot of each for review.
// Set ORCIE_PAGE_SHOTS=<dir> to keep them.
import { mkdirSync } from "node:fs";
import { randomBytes, generateKeyPairSync, sign } from "node:crypto";
import { createServer as netServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createGoogleClient } from "../src/google.js";
import { Names, SIGN_CLAIM } from "../src/names.js";
import { Registry } from "../src/registry.js";
import { createCloudServer } from "../src/server.js";
import { makeFakeGoogle } from "./fake-google.js";
import { makeCloud, rawX, TEST_NOW } from "./helpers.js";

const CLIENT_ID = "client-123.apps.googleusercontent.com";
const CALLBACK = "https://alpha.user.orcie.automapal.com/api/auth/cloud/callback";
const SHOTS = process.env["ORCIE_PAGE_SHOTS"];

const freePort = (): Promise<number> => new Promise((ok) => {
  const s = netServer().listen(0, "127.0.0.1", () => { const p = (s.address() as AddressInfo).port; s.close(() => ok(p)); });
});

let browser: Browser;
beforeAll(async () => { browser = await chromium.launch({ args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"] }); if (SHOTS) mkdirSync(SHOTS, { recursive: true }); });
afterAll(async () => { await browser?.close(); });

async function world() {
  const now = TEST_NOW;
  const c = makeCloud();
  const g = makeFakeGoogle({ clientId: CLIENT_ID, secret: "s", nowS: () => now });
  const registry = new Registry({ dbPath: join(c.dir, "cloud.db"), nowMs: () => now * 1000 });
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const names = new Names({ dbPath: join(c.dir, "cloud.db"), registry, origin, nowMs: () => now * 1000 });
  const google = createGoogleClient({ clientId: CLIENT_ID, clientSecret: () => "s", doFetch: g.doFetch, nowMs: () => now * 1000 });
  // Email sign-in on, so /signin offers both choices; the pages here never call it.
  const idp = { check: async () => undefined, api: {} as never };
  const { server } = createCloudServer({ store: c.store, registry, names, google, idp, subSecret: randomBytes(32), publicOrigin: origin, nowMs: () => now * 1000, pagesPerMinute: 10_000 });
  await new Promise<void>((r) => server.listen(port, "127.0.0.1", r));
  const k = generateKeyPairSync("ed25519");
  const s = registry.start(rawX(k.publicKey), "test");
  if (!s.ok) throw new Error("start");
  const a = registry.approve(s.requestId, "google:google-sub-1");
  if (!a.ok) throw new Error("approve");
  const signed = (body: Record<string, unknown>) => { const raw = Buffer.from(JSON.stringify(body)); return [raw, sign(null, Buffer.concat([Buffer.from(SIGN_CLAIM), raw]), k.privateKey).toString("base64url")] as const; };
  const cl = names.claim(...signed({ instance_id: a.instanceId, name: "alpha", nonce: randomBytes(16).toString("base64url"), iat: now }));
  const rid = cl.body["request_id"] as string;
  names.complete(rid, ...signed({ instance_id: a.instanceId, request_id: rid, nonce: randomBytes(16).toString("base64url"), iat: now }));
  const signinUrl = `${origin}/signin?${new URLSearchParams({ instance: a.instanceId, purpose: "signin", state: "s".repeat(32), nonce: "n".repeat(32), redirect_uri: CALLBACK })}`;
  return { g, origin, signinUrl, close: () => { server.close(); names.close(); registry.close(); c.store.close(); } };
}

/** What a person would notice: nothing wider than the window, every button at least 44 px tall and inside the card. */
async function looksRight(page: Page, width: number): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  const card = (await page.locator("main.card").boundingBox())!;
  expect(card.x).toBeGreaterThanOrEqual(0);
  expect(card.x + card.width).toBeLessThanOrEqual(width);
  for (const b of await page.locator("main.card button, main.card a.btn").all()) {
    const box = (await b.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.x).toBeGreaterThanOrEqual(card.x);
    expect(box.x + box.width).toBeLessThanOrEqual(card.x + card.width + 0.5);
  }
  await expect.poll(() => page.locator(".brand svg").count()).toBe(1);
}

const shot = async (page: Page, name: string): Promise<void> => { if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true }); };

describe("the cloud pages' look", () => {
  for (const [width, height] of [[1280, 800], [390, 844]] as const) {
    for (const locale of ["en-US", "zh-CN"] as const) {
      for (const scheme of width === 390 ? (["light", "dark"] as const) : (["light"] as const)) {
        it(`sign-in, email, link and confirm at ${width}, ${locale}, ${scheme}`, async () => {
          const w = await world();
          const ctx = await browser.newContext({ viewport: { width, height }, locale, colorScheme: scheme, extraHTTPHeaders: { "accept-language": locale } });
          const tag = `${width}-${locale}-${scheme}`;
          try {
            const page = await ctx.newPage();
            const blocked: string[] = [];
            page.on("console", (m) => { if (/Content Security Policy/.test(m.text())) blocked.push(m.text()); });
            await page.goto(w.signinUrl);
            const googleBtn = page.locator("a.btn.google");
            await expect.poll(() => googleBtn.locator("svg").count()).toBe(1);
            expect(await googleBtn.textContent()).toBe(locale === "zh-CN" ? "使用 Google 继续" : "Continue with Google");
            await looksRight(page, width);
            if (scheme === "dark") expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe("rgb(21, 22, 26)");
            await shot(page, `signin-${tag}`);

            await page.locator("a.btn", { hasText: locale === "zh-CN" ? "用邮箱登录" : "Sign in with email" }).click();
            await page.locator("#e").waitFor();
            await looksRight(page, width);
            await shot(page, `signin-email-${tag}`);

            await page.goto(`${w.origin}/link`);
            await page.locator("input[name=code]").fill("ABCD-EFGH");
            await looksRight(page, width);
            await shot(page, `link-${tag}`);

            // The confirmation after Google: the stand-in's consent for the authorize URL /signin/google sent the browser to.
            await page.goto(w.signinUrl);
            let googleUrl: string | undefined;
            page.on("request", (r) => { if (r.url().startsWith("https://accounts.google.com/")) googleUrl = r.url(); });
            await page.locator("a.btn.google").click().catch(() => undefined);
            await expect.poll(() => googleUrl).toBeDefined();
            await page.goto(`${w.origin}/auth/google/callback?${new URLSearchParams(w.g.consent(googleUrl!))}`);
            await page.locator("button.primary").waitFor();
            await looksRight(page, width);
            await shot(page, `confirm-${tag}`);
            expect(blocked).toEqual([]);
          } finally { await ctx.close(); w.close(); }
        });
      }
    }
  }
});
