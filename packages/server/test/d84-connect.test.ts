// D84 step 2: Connect on the instance (docs/design/d84-connect.md, polling as amended by D86). The in-process cloud stands in for
// the cloud and for Google: it checks the signed register as the cloud does and hands back an RS256 ID token in Google's form,
// which the instance checks with its real code (domain/google-idtoken.ts) against the keys it fetched from Google's key-set URL.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../src/adapters/http/server.js";
import { openSqliteAudit } from "../src/adapters/sqlite-audit.js";
import { openSqlitePeople, OWNER_ID } from "../src/adapters/sqlite-people.js";
import { openSqliteCloud } from "../src/adapters/sqlite-cloud.js";
import { d84RegisterText } from "../src/adapters/cloud-client.js";
import { loadPeerIdentity } from "../src/adapters/peer-identity.js";
import { createPublicKey, verify } from "node:crypto";
import { ownerSession } from "./browser-auth.js";

let dir = "", srv: RunningServer | undefined, skew = 0;
// Real time (the two-step code is made from it), moved forward by `skew` for the 10-minute limits.
const clock = { now: () => new Date(Date.now() + skew) };
afterEach(async () => { await srv?.stop(); srv = undefined; skew = 0; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

type Who = { cookie: string; csrf: string };
async function boot(o: { ownerSub?: string; enroll?: boolean } = {}) {
  dir = mkdtempSync(join(tmpdir(), "orcie-d84-"));
  if (o.ownerSub) { const p = openSqlitePeople(dir, "default", new Date()); p.setSub(OWNER_ID, o.ownerSub, "old@example.com"); p.close(); }
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, clock });
  return ownerSession(srv.url, dir, o.enroll ?? true);
}
const tc = () => srv!.testCloudConnect!;
const call = (method: string, path: string, who: Who, body?: unknown) =>
  fetch(srv!.url + path, { method, headers: { cookie: who.cookie, "x-csrf-token": who.csrf, ...(body === undefined ? {} : { "content-type": "application/json" }) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const connect = (who: Who, name = "ada-home") => call("POST", "/api/cloud/connect", who, { name });
const poll = async (who: Who) => { const r = await call("GET", "/api/cloud/connect", who); return { status: r.status, body: r.status === 200 ? await r.json() as Record<string, unknown> : undefined }; };
const confirm = (who: Who) => call("POST", "/api/cloud/connect/confirm", who);
const cancel = (who: Who) => call("POST", "/api/cloud/connect/cancel", who);
const audits = () => { const a = openSqliteAudit(dir, "default"); const r = a.recent(300); a.close(); return r.map((e) => [e.kind, e.detail] as const); };
const owner = () => { const p = openSqlitePeople(dir, "default", new Date()); const o = p.get(OWNER_ID)!; p.close(); return o; };
const cloudState = async (who: Who) => (await call("GET", "/api/cloud", who)).json() as Promise<Record<string, unknown>>;
/** Polls until the state leaves "waiting" (the GET asks the cloud once each time). */
async function settle(who: Who) {
  for (let i = 0; i < 50; i++) { const p = await poll(who); if (p.status !== 200 || p.body!["state"] !== "waiting") return p; await new Promise((ok) => setTimeout(ok, 10)); }
  throw new Error("still waiting");
}

describe("D84 step 2: Connect with one Google sign-in", () => {
  it("POST starts a flow: the cloud gets the name and this instance's own nonce, signed with the instance key; the answer is the approve page", async () => {
    const me = await boot();
    const r = await connect(me);
    expect(r.status).toBe(200);
    expect(((await r.json()) as { approveUrl: string }).approveUrl).toMatch(/^https:\/\/cloud\.test\.invalid\/approve\//);
    const sent = srv!.testCloudNames!.lastRegister()!;
    expect(sent).toMatchObject({ name: "ada-home", public_key: loadPeerIdentity(dir).publicKey.toString("base64url") });
    expect(String(sent["nonce"])).toMatch(/^[A-Za-z0-9_-]{43}$/); // 32 random bytes
    const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: String(sent["public_key"]) }, format: "jwk" });
    expect(verify(null, Buffer.from(d84RegisterText(sent as never)), key, Buffer.from(String(sent["sig"]), "base64url"))).toBe(true);
    expect(tc().pending()!.nonce).toBe(sent["nonce"]);
    expect(await poll(me)).toEqual({ status: 200, body: { state: "waiting" } });
    expect(owner().googleSub).toBeNull();
  });

  it("a passing token shows the email to confirm; nothing is bound or registered until confirm; confirm binds exactly the token's sub, one audit line without the email", async () => {
    const me = await boot();
    await connect(me);
    tc().approve({ sub: "1234567890", email: "Ada@Example.com" });
    expect(await settle(me)).toEqual({ status: 200, body: { state: "confirm", email: "ada@example.com" } });
    expect(owner().googleSub).toBeNull();
    expect((await cloudState(me))["registered"]).toBe(false);
    expect((await confirm(me)).status).toBe(204);
    expect(owner()).toMatchObject({ googleSub: "1234567890", email: "ada@example.com" });
    const st = await cloudState(me);
    expect(st).toMatchObject({ registered: true, instanceId: "inst_test", name: "ada-home", nameState: "active" });
    expect(st["disconnectPending"]).toBeUndefined();
    const linked = audits().filter(([k]) => k === "owner.google_linked");
    expect(linked).toEqual([["owner.google_linked", ""]]);
    expect(JSON.stringify(audits())).not.toContain("ada@example.com");
    // Spent: the flow is gone and a second confirm finds nothing.
    expect((await poll(me)).status).toBe(404);
    expect((await confirm(me)).status).toBe(404);
    expect(tc().registered()).toBe(true);
  });

  it("the same sub as the bound owner is a no-op binding and connects", async () => {
    const me = await boot({ ownerSub: "1234567890" });
    await connect(me);
    tc().approve({ sub: "1234567890", email: "ada@example.com" });
    expect((await settle(me)).body).toEqual({ state: "confirm", email: "ada@example.com" });
    expect((await confirm(me)).status).toBe(204);
    expect(owner().googleSub).toBe("1234567890");
    expect((await cloudState(me))["registered"]).toBe(true);
  });

  // Each failure after `complete`: the signed delete goes at once, nothing is bound, nothing registered here (one case per code).
  const failures: Array<[string, Parameters<NonNullable<RunningServer["testCloudConnect"]>["approve"]>[0], string?]> = [
    ["token_invalid", { sub: "1", email: "a@example.com", over: { nonce: "another-flows-nonce-aaaaaaaaaaaaaaaa" } }],
    ["token_invalid", { sub: "1", email: "a@example.com", over: { aud: "someone-elses-client.apps.googleusercontent.com" } }],
    ["token_invalid", { sub: "1", email: "a@example.com", otherKey: true }],
    ["token_invalid", { sub: "1", email: "a@example.com", over: { exp: Math.floor(Date.now() / 1000) - 120, iat: Math.floor(Date.now() / 1000) - 3720 } }],
    ["token_invalid", { sub: "1", email: "a@example.com", header: { alg: "none" } }],
    ["token_invalid", { sub: "1", email: "a@example.com", token: "not-a-token" }],
    ["token_stale", { sub: "1", email: "a@example.com", over: { iat: Math.floor(Date.now() / 1000) - 11 * 60 } }],
    ["email_unverified", { sub: "1", email: "a@example.com", over: { email_verified: false } }],
    ["owner_linked_elsewhere", { sub: "222", email: "a@example.com" }, "111"],
  ];
  for (const [code, approve, bound] of failures) {
    it(`${code} (${JSON.stringify(approve.over ?? approve.header ?? (approve.otherKey ? "another key" : approve.token ? "junk" : ""))}): refused, the registration deleted at the cloud, nothing bound`, async () => {
      const me = await boot(bound ? { ownerSub: bound } : {});
      await connect(me);
      tc().approve(approve);
      expect(await settle(me)).toEqual({ status: 200, body: { state: "failed", code } });
      expect(tc().registered()).toBe(false);
      expect(owner().googleSub).toBe(bound ?? null);
      expect(await cloudState(me)).toMatchObject({ registered: false });
      expect((await cloudState(me))["disconnectPending"]).toBeUndefined();
      expect((await confirm(me)).status).toBe(404);
      expect(audits()).toContainEqual(["cloud.connect_failed", code]);
    });
  }

  it("a token with no id_token at all (a cloud before D84) fails as token_invalid and is deleted", async () => {
    const me = await boot();
    await connect(me);
    tc().approve({ sub: "1", email: "a@example.com", token: "" });
    expect((await settle(me)).body).toEqual({ state: "failed", code: "token_invalid" });
    expect(tc().registered()).toBe(false);
  });

  it("the owner declines the email: nothing bound, the cloud registration deleted, the flow gone", async () => {
    const me = await boot();
    await connect(me);
    tc().approve({ sub: "1234567890", email: "ada@example.com" });
    await settle(me);
    expect((await cancel(me)).status).toBe(204);
    expect(tc().registered()).toBe(false);
    expect(owner().googleSub).toBeNull();
    expect((await poll(me)).status).toBe(404);
    expect((await confirm(me)).status).toBe(404);
    expect(audits()).toContainEqual(["cloud.connect_cancelled", ""]);
  });

  it("cancel at Google or on the cloud page comes back as cancelled", async () => {
    const me = await boot();
    await connect(me);
    tc().decline();
    expect((await settle(me)).body).toEqual({ state: "failed", code: "cancelled" });
  });

  it("no confirm in 10 minutes: binds nothing, deletes the registration, and the flow answers 404", async () => {
    const me = await boot();
    await connect(me);
    tc().approve({ sub: "1234567890", email: "ada@example.com" });
    await settle(me);
    skew = 10 * 60_000 + 1000;
    expect((await poll(me)).status).toBe(404);
    expect(tc().registered()).toBe(false);
    expect((await confirm(me)).status).toBe(404);
    expect(owner().googleSub).toBeNull();
  });

  it("another session: GET, confirm and cancel get 404 and leave the flow untouched", async () => {
    // No two-step set up, so a second owner session reaches the routes; it is still not the session that started the flow.
    const me = await boot({ enroll: false });
    await connect(me);
    tc().approve({ sub: "1234567890", email: "ada@example.com" });
    await settle(me);
    const other = await ownerSession(srv!.url, dir, false);
    expect((await poll(other)).status).toBe(404);
    expect((await confirm(other)).status).toBe(404);
    expect((await cancel(other)).status).toBe(404);
    expect((await poll(me)).body).toEqual({ state: "confirm", email: "ada@example.com" });
    expect(tc().registered()).toBe(true); // registered at the cloud, waiting on this owner's answer
    expect((await confirm(me)).status).toBe(204);
  });

  it("GET with no flow, and confirm or cancel with no flow, are 404", async () => {
    const me = await boot();
    expect((await poll(me)).status).toBe(404);
    expect((await confirm(me)).status).toBe(404);
    expect((await cancel(me)).status).toBe(404);
  });

  it("a confirm before the token checks passed is 404 (waiting); the email is never in the waiting state", async () => {
    const me = await boot();
    await connect(me);
    expect((await confirm(me)).status).toBe(404);
    expect((await poll(me)).body).toEqual({ state: "waiting" });
  });

  it("refusals before any approve page: a bad name, a taken name, already connected", async () => {
    const me = await boot();
    expect((await connect(me, "A")).status).toBe(400);
    expect((await call("POST", "/api/cloud/connect", me, { name: "ok-name", extra: 1 })).status).toBe(400);
    srv!.testCloudNames!.take("taken-name");
    const t = await connect(me, "taken-name");
    expect(t.status).toBe(409);
    expect(await t.json()).toMatchObject({ code: "name_taken" });
    await connect(me);
    tc().approve({ sub: "1234567890", email: "ada@example.com" });
    await settle(me);
    await confirm(me);
    const again = await connect(me, "other-name");
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ code: "already_registered" });
  });

  it("a second Connect from the same session replaces the first (deleting what the first registered)", async () => {
    const me = await boot();
    await connect(me, "first-name");
    tc().approve({ sub: "1234567890", email: "ada@example.com" });
    await settle(me);
    expect(tc().registered()).toBe(true);
    expect((await connect(me, "second-name")).status).toBe(200);
    expect(tc().registered()).toBe(false);
    expect((await poll(me)).body).toEqual({ state: "waiting" });
  });

  it("a crash between complete and confirm: the registration is kept as a pending delete, so a restart releases it", async () => {
    const me = await boot();
    await connect(me);
    tc().approve({ sub: "1234567890", email: "ada@example.com" });
    await settle(me);
    const c = openSqliteCloud(dir);
    expect(c.pendingDelete()).toBe("inst_test");
    expect(c.registration()).toBeUndefined();
    c.close?.();
  });

  it("two-step set up but not passed in this session: refused before the route", async () => {
    await boot();
    const half = await ownerSession(srv!.url, dir, false);
    expect((await connect(half)).status).toBe(403);
    expect(tc().calls().connectCalls).toBe(0);
  });

  it("without two-step set up, the local owner can connect (two-step passed if set up)", async () => {
    const me = await boot({ enroll: false });
    expect((await connect(me)).status).toBe(200);
  });
});
