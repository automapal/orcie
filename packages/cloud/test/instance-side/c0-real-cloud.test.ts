// C0 and C1 end to end: the instance's real cloud client (cloud-client.ts, with its SQLite store) against the real cloud server
// (packages/cloud), with only Google stood in. Registration approved by the owner on /approve after Google, the key list
// fetched and checked against the pinned root, a sign-in through /signin and Google with the one-time code traded server to
// server, and a C1 name approved on /approve, after which the public sign-in address is accepted.
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createGoogleClient } from "../../src/google.js";
import { KeyStore } from "../../src/keystore.js";
import { Names } from "../../src/names.js";
import { Registry } from "../../src/registry.js";
import { createCloudServer } from "../../src/server.js";
import { FLOW_COOKIE, instanceSub } from "../../src/web.js";
import { makeFakeGoogle } from "../fake-google.js";
import { macKey, makeRoot } from "../helpers.js";
import { newWrappingKey, wrappingPublicFromRaw } from "../../src/seal.js";
import { createCloudSignIn } from "../public.js";
import { openSqliteCloud } from "../public.js";

const DAY = 86_400;
const CLIENT_ID = "client-e2e.apps.googleusercontent.com";
const SECRET = "e2e-google-secret";
const nowS = () => Math.floor(Date.now() / 1000);
const cleanup: (() => void)[] = [];
afterEach(() => { for (const f of cleanup.splice(0).reverse()) f(); });

async function world() {
  const dir = mkdtempSync(join(tmpdir(), "orcie-c0-e2e-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  // The cloud, with keys as the Mac's daily run uploads them (version numbered as tools/cloud-root.mjs does).
  const root = makeRoot();
  // The cloud hands out links on its own origin: here, the test listener's.
  const port = await new Promise<number>((r) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as AddressInfo).port; s.close(() => r(p)); }); });
  const base = `http://127.0.0.1:${port}`;
  // D92: the cloud signs as its own origin (a self-hosted cloud never signs as the official one); the instance is told to expect it.
  const wrap = newWrappingKey();
  const store = new KeyStore({ dbPath: join(dir, "cloud.db"), wrappingPrivatePem: wrap.privatePem, root: root.publicKey, issuer: base });
  const k = macKey(wrappingPublicFromRaw(wrap.publicRaw)!, "k1", nowS() + 6 * DAY);
  expect(store.importRun({ wrapping_key_id: wrap.id, keys: [k], lists: [root.signList({ iss: base, version: nowS() * 100, iat: nowS() - 60, keys: [{ kid: "k1", x: k.x, exp: k.exp }] })] })).toMatchObject({ ok: true });
  const registry = new Registry({ dbPath: join(dir, "cloud.db") });
  const names = new Names({ dbPath: join(dir, "cloud.db"), registry, origin: base });
  const g = makeFakeGoogle({ clientId: CLIENT_ID, secret: SECRET, nowS });
  const subSecret = randomBytes(32);
  const { server } = createCloudServer({ store, registry, names, google: createGoogleClient({ clientId: CLIENT_ID, clientSecret: () => SECRET, doFetch: g.doFetch }), subSecret, publicOrigin: base });
  await new Promise<void>((r) => server.listen(port, "127.0.0.1", r));
  cleanup.push(() => { server.close(); names.close(); registry.close(); store.close(); });

  // The instance, with its own key and SQLite store, pinned to the cloud's root.
  const ik = generateKeyPairSync("ed25519");
  const istore = openSqliteCloud(join(dir, "instance"));
  cleanup.push(() => istore.close());
  const client = createCloudSignIn({ store: istore, root: root.publicKey, instanceKey: ik.privateKey, instancePublic: Buffer.from(ik.publicKey.export({ format: "jwk" }).x as string, "base64url"), nowS, nowMs: Date.now, base, issuer: base });

  /** The owner's browser on the cloud's pages: the link, Google, then (for /approve) the Approve button. */
  const browser = {
    async approve(url: string, claims: Record<string, unknown> = {}) {
      const start = await fetch(url, { redirect: "manual" });
      expect(start.status).toBe(302);
      const cookie = /__Host-orcie-flow=([^;]+)/.exec(start.headers.get("set-cookie")!)![1]!;
      const page = await fetch(`${base}/auth/google/callback?${new URLSearchParams(g.consent(start.headers.get("location")!, claims))}`, { headers: { cookie: `${FLOW_COOKIE}=${cookie}` } });
      expect(page.status).toBe(200);
      const csrf = /name="csrf" value="([^"]+)"/.exec(await page.text())![1]!;
      const r = await fetch(`${base}/approve`, { method: "POST", headers: { cookie: `${FLOW_COOKIE}=${cookie}`, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ csrf, decision: "approve" }).toString() });
      expect(r.status).toBe(200);
    },
    /** D94: the web Connect's one-time link through Google; the cloud registers right after Google, with no approve page. */
    async connect(url: string, claims: Record<string, unknown> = {}) {
      const start = await fetch(url, { redirect: "manual" });
      expect(start.status).toBe(302);
      const cookie = /__Host-orcie-flow=([^;]+)/.exec(start.headers.get("set-cookie")!)![1]!;
      const page = await fetch(`${base}/auth/google/callback?${new URLSearchParams(g.consent(start.headers.get("location")!, claims))}`, { headers: { cookie: `${FLOW_COOKIE}=${cookie}` } });
      expect(page.status).toBe(200);
      expect(await page.text()).not.toContain('name="csrf"');
    },
    /** Follows a sign-in link through Google; returns where the cloud sends the browser back. */
    async signIn(url: string, claims: Record<string, unknown> = {}) {
      const start = await fetch(url, { redirect: "manual" });
      expect(start.status).toBe(302);
      const cookie = /__Host-orcie-flow=([^;]+)/.exec(start.headers.get("set-cookie")!)![1]!;
      let back = await fetch(`${base}/auth/google/callback?${new URLSearchParams(g.consent(start.headers.get("location")!, claims))}`, { redirect: "manual", headers: { cookie: `${FLOW_COOKIE}=${cookie}` } });
      if (back.status === 200) {
        // A public name: the confirmation page; the person presses Sign in.
        const csrf = /name="csrf" value="([^"]+)"/.exec(await back.text())![1]!;
        back = await fetch(`${base}/signin/confirm`, { method: "POST", redirect: "manual", headers: { cookie: `${FLOW_COOKIE}=${cookie}`, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ csrf, decision: "continue" }).toString() });
      }
      expect(back.status).toBe(302);
      return new URL(back.headers.get("location")!);
    },
  };
  return { client, browser, subSecret, base, registry, names, istore };
}

describe("C0 and C1 against the real cloud", () => {
  it("registers, signs in with Google through the cloud, and trades the code for an assertion the instance accepts", async () => {
    const w = await world();
    const reg = await w.client.register();
    if (!reg.ok) throw new Error(reg.reason);
    expect(await reg.finish()).toBe("waiting"); // the owner hasn't approved yet
    await w.browser.approve(reg.approveUrl);
    expect(await reg.finish()).toBe("registered");
    const id = w.client.instanceId()!;
    expect(w.registry.instance(id)?.owner).toBe("google:google-sub-1");
    expect(w.client.available()).toBe(true); // the key list was fetched and passed the root check

    const nonce = randomBytes(24).toString("base64url"), state = randomBytes(24).toString("base64url");
    const back = await w.browser.signIn(w.client.authorizeUrl({ purpose: "signin", state, nonce, redirectUri: "http://127.0.0.1:7821/api/auth/cloud/callback" }));
    expect(back.origin + back.pathname).toBe("http://127.0.0.1:7821/api/auth/cloud/callback");
    expect(back.searchParams.get("state")).toBe(state);
    const r = await w.client.exchange({ code: back.searchParams.get("code")!, purpose: "signin", nonce });
    expect(r).toEqual({ ok: true, value: expect.objectContaining({ sub: instanceSub(w.subSecret, "google-sub-1", id), email: "owner@example.com", emailVerified: true, name: "Owner" }) });
    // Used once.
    expect(await w.client.exchange({ code: back.searchParams.get("code")!, purpose: "signin", nonce })).toEqual({ ok: false, reason: "exchange_refused" });
    // A link flow's code is refused as a sign-in (the purpose is in the assertion).
    const n2 = randomBytes(24).toString("base64url");
    const b2 = await w.browser.signIn(w.client.authorizeUrl({ purpose: "link", state, nonce: n2, redirectUri: "http://127.0.0.1:7821/api/auth/cloud/callback" }));
    expect(await w.client.exchange({ code: b2.searchParams.get("code")!, purpose: "signin", nonce: n2 })).toEqual({ ok: false, reason: "purpose" });
  });

  it("D94 Connect with a name: the registration alone gives the relay no name; the instance's first claim is approved at once", async () => {
    const w = await world();
    const nonce = randomBytes(32).toString("base64url");
    const c = await w.client.connect("newcomer", nonce);
    if (!c.ok) throw new Error(c.reason);
    await w.browser.connect(c.approveUrl, { nonce });
    const out = await c.finish();
    if (out.kind !== "registered") throw new Error(out.kind);
    expect(out.name).toBe("newcomer");
    // Kept by the server only after Google's token passes its checks (server.ts); here, as it does then.
    w.istore.setRegistration({ instanceId: out.instanceId, registeredAt: new Date().toISOString() });
    // What the relay asks: nothing yet. This is the state a live Connect was left in before the instance claimed (name_unknown).
    expect(w.names.activeName(out.instanceId)).toBeUndefined();
    // The instance claims exactly that name: approved with no second page (D99: a registration never named).
    const claim = await w.client.claimName("newcomer");
    if (!claim.ok) throw new Error(claim.code);
    expect(await w.client.completeName(claim.requestId)).toEqual({ kind: "approved", name: "newcomer", changed: false });
    expect(w.names.activeName(out.instanceId)).toBe("newcomer");
    expect(w.names.audit().map((a) => a.kind)).toEqual(["claim.auto_approved"]);
  });

  it("C1: a first name is approved at once (D99); a rename waits for the owner on /approve; then its public address is a valid sign-in return", async () => {
    const w = await world();
    const reg = await w.client.register();
    if (!reg.ok) throw new Error(reg.reason);
    await w.browser.approve(reg.approveUrl);
    expect(await reg.finish()).toBe("registered");
    const pub = "https://alpha.user.orcie.automapal.com/api/auth/cloud/callback";
    const before = await fetch(w.client.authorizeUrl({ purpose: "signin", state: "s".repeat(32), nonce: "n".repeat(32), redirectUri: pub }), { redirect: "manual" });
    expect(before.status).toBe(400); // no name yet

    const first = await w.client.claimName("first1");
    if (!first.ok) throw new Error(first.code);
    expect(await w.client.completeName(first.requestId)).toEqual({ kind: "approved", name: "first1", changed: false });
    const c = await w.client.claimName("alpha");
    if (!c.ok) throw new Error(c.code);
    expect(await w.client.completeName(c.requestId)).toEqual({ kind: "waiting" });
    await w.browser.approve(c.approveUrl);
    expect(await w.client.completeName(c.requestId)).toEqual({ kind: "approved", name: "alpha", changed: true });

    const nonce = randomBytes(24).toString("base64url");
    const back = await w.browser.signIn(w.client.authorizeUrl({ purpose: "signin", state: "s".repeat(32), nonce, redirectUri: pub }));
    expect(back.origin).toBe("https://alpha.user.orcie.automapal.com");
    expect((await w.client.exchange({ code: back.searchParams.get("code")!, purpose: "signin", nonce })).ok).toBe(true);
  });
});
