// The public-name confirmation page in a real browser (Chromium through Playwright), the way a person uses it: the cloud's
// pages, Google stood in, and no host but 127.0.0.1 resolvable. fetch ignores CSP, so only a
// browser shows whether the page's form post may follow its redirect to the instance (QA on db6d365: with form-action 'self'
// alone, Chromium blocks it and the person is stuck on Sign in).
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { createServer as netServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { chromium, type Browser } from "@playwright/test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createGoogleClient } from "../src/google.js";
import { Names, SIGN_CLAIM } from "../src/names.js";
import { Registry } from "../src/registry.js";
import { createCloudServer } from "../src/server.js";
import { makeFakeGoogle } from "./fake-google.js";
import { makeCloud, rawX, TEST_NOW } from "./helpers.js";

const CLIENT_ID = "client-123.apps.googleusercontent.com";
const SECRET = "google-secret-never-shown";
const PUBLIC = "https://alpha.user.orcie.automapal.com";
const CALLBACK = `${PUBLIC}/api/auth/cloud/callback`;

const freePort = (): Promise<number> => new Promise((ok) => {
  const s = netServer().listen(0, "127.0.0.1", () => { const p = (s.address() as AddressInfo).port; s.close(() => ok(p)); });
});

let browser: Browser;
beforeAll(async () => { browser = await chromium.launch({ args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"] }); });
afterAll(async () => { await browser?.close(); });

describe("C0 confirmation page in a real browser", () => {
  async function world() {
    const now = TEST_NOW;
    const c = makeCloud();
    const g = makeFakeGoogle({ clientId: CLIENT_ID, secret: SECRET, nowS: () => now });
    const registry = new Registry({ dbPath: join(c.dir, "cloud.db"), nowMs: () => now * 1000 });
    const port = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const names = new Names({ dbPath: join(c.dir, "cloud.db"), registry, origin, nowMs: () => now * 1000 });
    const google = createGoogleClient({ clientId: CLIENT_ID, clientSecret: () => SECRET, doFetch: g.doFetch, nowMs: () => now * 1000 });
    const { server } = createCloudServer({ store: c.store, registry, names, google, subSecret: randomBytes(32), publicOrigin: origin, nowMs: () => now * 1000 });
    await new Promise<void>((r) => server.listen(port, "127.0.0.1", r));
    // A registered instance that holds the name "alpha".
    const k = generateKeyPairSync("ed25519");
    const s = registry.start(rawX(k.publicKey), "test");
    if (!s.ok) throw new Error("start");
    const a = registry.approve(s.requestId, "google:google-sub-1");
    if (!a.ok) throw new Error("approve");
    const signed = (body: Record<string, unknown>) => { const raw = Buffer.from(JSON.stringify(body)); return [raw, sign(null, Buffer.concat([Buffer.from(SIGN_CLAIM), raw]), k.privateKey).toString("base64url")] as const; };
    const cl = names.claim(...signed({ instance_id: a.instanceId, name: "alpha", nonce: randomBytes(16).toString("base64url"), iat: now }));
    const rid = cl.body["request_id"] as string;
    // D99: an instance's first name is approved at once, so there is nothing left to approve; the owner never sees /approve for it.
    expect(names.approve(rid, "google:google-sub-1")).toEqual({ ok: false, code: "already_decided" });
    expect(names.complete(rid, ...signed({ instance_id: a.instanceId, request_id: rid, nonce: randomBytes(16).toString("base64url"), iat: now })).status).toBe(200);
    const close = () => { server.close(); names.close(); registry.close(); c.store.close(); };
    const signinUrl = `${origin}/signin?${new URLSearchParams({ instance: a.instanceId, purpose: "signin", state: "s".repeat(32), nonce: "n".repeat(32), redirect_uri: CALLBACK })}`;
    // D99: a rename is what still waits for the owner on /approve?purpose=name.
    const rename = (name: string) => names.claim(...signed({ instance_id: a.instanceId, name, nonce: randomBytes(16).toString("base64url"), iat: now })).body["request_id"] as string;
    const pending = (rid: string) => names.pending(rid);
    return { g, origin, signinUrl, registry, rename, pending, close };
  }

  /**
   * The person after Google, on the cloud's confirmation page. The browser starts at /signin and gets the flow cookie; Google's step
   * is the stand-in (Playwright doesn't route a request that follows a redirect), and the browser then opens the cloud's callback. Chromium
   * resolves no host but 127.0.0.1, so nothing leaves the machine; the instance's address fails to resolve, but the request
   * for it (the redirect the form post was allowed to follow) is seen.
   */
  async function open(w: Awaited<ReturnType<typeof world>>, startUrl = w.signinUrl, title = "Sign in to this Orcie?") {
    const ctx = await browser.newContext();
    const first = await ctx.newPage();
    // /signin sets the flow cookie in this browser and sends it to Google; Google's address doesn't resolve here, so the
    // consent step is the stand-in's, for the authorize URL the browser was sent to.
    let googleUrl: string | undefined;
    first.on("request", (r) => { if (r.url().startsWith("https://accounts.google.com/")) googleUrl = r.url(); });
    await first.goto(startUrl).catch(() => undefined);
    await first.close();
    expect(googleUrl).toBeDefined();
    expect((await ctx.cookies(w.origin)).map((c) => c.name)).toContain("__Host-orcie-flow");
    const back = w.g.consent(googleUrl!);
    const page = await ctx.newPage();
    const reached: string[] = [];
    page.on("request", (r) => { if (r.url().startsWith(PUBLIC)) reached.push(r.url()); });
    const blocked: string[] = [];
    page.on("console", (m) => { if (/Content Security Policy/.test(m.text())) blocked.push(m.text()); });
    const r = await page.goto(`${w.origin}/auth/google/callback?${new URLSearchParams(back)}`);
    expect(r?.status()).toBe(200);
    expect(await page.title()).toBe(title);
    return { ctx, page, reached, blocked };
  }

  it("clicking Sign in lands on the instance's callback with the code and its state", async () => {
    const w = await world();
    try {
      const { ctx, page, reached, blocked } = await open(w);
      expect(await page.textContent("body")).toContain("https://alpha.user.orcie.automapal.com");
      await page.getByRole("button", { name: "Sign in" }).click();
      await expect.poll(() => reached.length, { timeout: 10_000 }).toBe(1);
      const at = new URL(reached[0]!);
      expect(at.origin + at.pathname).toBe(CALLBACK);
      expect(at.searchParams.get("code")).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(at.searchParams.get("state")).toBe("s".repeat(32));
      expect(blocked).toEqual([]);
      await ctx.close();
    } finally { w.close(); }
  });

  it("Cancel (the focused button) stays on the cloud and never reaches the instance", async () => {
    const w = await world();
    try {
      const { ctx, page, reached } = await open(w);
      expect(await page.evaluate(() => (document.activeElement as HTMLButtonElement | null)?.value)).toBe("cancel");
      await page.getByRole("button", { name: "Cancel" }).click();
      await page.waitForFunction(() => document.title === "Cancelled");
      expect(new URL(page.url()).origin).toBe(w.origin);
      expect(reached).toEqual([]);
      await ctx.close();
    } finally { w.close(); }
  });

  // The same browser rules on /approve: its form post must carry the page's own Origin (under Referrer-Policy no-referrer
  // Chromium sends `Origin: null`, which the Origin check refuses, so the owner could never approve).
  it("/approve: the owner presses Approve and the registration is approved", async () => {
    const w = await world();
    try {
      const k = generateKeyPairSync("ed25519");
      const reg = await (await fetch(`${w.origin}/api/v1/instances`, { method: "POST", body: JSON.stringify({ public_key: rawX(k.publicKey) }) })).json() as Record<string, string>;
      const { ctx, page, blocked } = await open(w, `${w.origin}/approve?request=${reg["request_id"]}`, "Approve this Orcie?");
      await page.getByRole("button", { name: "Approve" }).click();
      await page.waitForFunction(() => document.title === "Approved");
      expect(blocked).toEqual([]);
      await ctx.close();
    } finally { w.close(); }
  });
  it("/approve?purpose=name: a rename waits, the owner presses Approve, and the new address is approved", async () => {
    const w = await world();
    try {
      const rid = w.rename("beta");
      expect(w.pending(rid)?.name).toBe("beta"); // D99: unlike the first name, a rename is not approved at once
      const { ctx, page, blocked } = await open(w, `${w.origin}/approve?request=${rid}&purpose=name`, "Approve this address?");
      await page.getByRole("button", { name: "Approve" }).click();
      await page.waitForFunction(() => document.title === "Approved");
      expect(await page.textContent("body")).toContain("https://beta.user.orcie.automapal.com");
      expect(w.pending(rid)).toBeUndefined(); // decided
      expect(blocked).toEqual([]);
      await ctx.close();
    } finally { w.close(); }
  });
});
