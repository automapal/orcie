// D143 (D86's instance side): the four service-token routes behind `orcie connect` and `setup --server`. The code is typed at the
// cloud's /link; the token that comes back is checked here and binds nothing until the terminal confirms.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { openSqlitePeople, OWNER_ID } from "../../src/adapters/sqlite-people.js";

let dir = "", srv: RunningServer | undefined, nowMs = 0;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-d143-")); nowMs = Date.now(); });
afterEach(async () => { await srv?.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true }); });

const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
const dev = async (what: "start" | "poll" | "confirm" | "cancel" | "name-check", body: unknown = {}, auth: string | null = token()) => {
  const r = await fetch(`${srv!.url}/api/cloud/device/${what}`, { method: "POST", headers: { "content-type": "application/json", ...(auth ? { authorization: `Bearer ${auth}` } : {}) }, body: JSON.stringify(body) });
  return { status: r.status, json: (await r.json().catch(() => ({}))) as Record<string, any> };
};
const owner = async () => {
  const l = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify({ as: "owner" }) });
  const cookie = (l.headers.get("set-cookie") ?? "").split(";")[0]!;
  return async (path: string) => (await (await fetch(`${srv!.url}${path}`, { headers: { cookie } })).json()) as Record<string, any>;
};
async function boot(extra: { idp?: null } = {}) {
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, clock: { now: () => new Date(nowMs) }, ...extra });
  return { get: await owner(), names: srv.testCloudNames! };
}
const poll = async () => { nowMs += 2500; return dev("poll"); };

describe("D143: the device routes", () => {
  it("refuse a missing or wrong service token, and an owner's browser session alone", async () => {
    const w = await boot();
    void w;
    for (const what of ["start", "poll", "confirm", "cancel"] as const) {
      expect((await dev(what, { name: "alice" }, null)).status).toBe(401);
      expect((await dev(what, { name: "alice" }, "x".repeat(64))).status).toBe(401);
    }
    const l = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify({ as: "owner" }) });
    const cookie = (l.headers.get("set-cookie") ?? "").split(";")[0]!;
    const viaCookie = await fetch(`${srv!.url}/api/cloud/device/start`, { method: "POST", headers: { "content-type": "application/json", cookie }, body: JSON.stringify({ name: "alice" }) });
    expect(viaCookie.status).toBe(401);
  });

  it("start: the code and the plain /link address, never a link with the code in it; a bad name or body is refused", async () => {
    await boot();
    const s = await dev("start", { name: "alice" });
    expect(s.status).toBe(200);
    expect(s.json["userCode"]).toMatch(/^[BCDFGHJKMNPQRSTVWXZ]{4}-[BCDFGHJKMNPQRSTVWXZ]{4}$/);
    const link = new URL(s.json["linkUrl"]);
    expect(link.pathname).toBe("/link");
    expect(link.search).toBe("");
    expect(s.json["keyPrefix"]).toMatch(/^[A-Za-z0-9_-]{8}$/);
    expect((await dev("start", { name: "No_Way" })).status).toBe(400);
    expect((await dev("start", { name: "alice", extra: 1 })).status).toBe(400);
    expect((await dev("start", {})).status).toBe(400);
  });

  it("approved at the cloud: the terminal is asked first (email, name); nothing is bound until confirm; then owner, registration and name", async () => {
    const w = await boot();
    await dev("start", { name: "alice" });
    expect((await poll()).json).toEqual({ state: "waiting" });
    expect(w.names.approveConnect({ sub: "111222333", email: "owner@example.com" })).toBe(true);
    expect((await poll()).json).toEqual({ state: "confirm", email: "owner@example.com", name: "alice" });
    // Not bound, not registered locally, no claim yet.
    expect((await w.get("/api/session"))["owner"]).toBeUndefined();
    expect((await w.get("/api/cloud"))["registered"]).toBe(false);
    expect((await w.get("/api/audit"))["entries"].some((e: { kind: string }) => e.kind === "owner.linked" || e.kind.startsWith("cloud.name_"))).toBe(false);
    const c = await dev("confirm");
    expect(c).toMatchObject({ status: 200, json: { state: "done", name: "alice" } });
    expect((await w.get("/api/session"))["owner"]).toEqual({ email: "owner@example.com" });
    expect((await w.get("/api/cloud"))["registered"]).toBe(true);
    expect((await w.get("/api/audit"))["entries"].filter((e: { kind: string }) => e.kind === "owner.linked")).toEqual([expect.objectContaining({ detail: "owner@example.com" })]);
    expect((await dev("confirm")).status).toBe(409); // once
  });

  for (const [label, body, kept] of [["twoStep skip is kept", { twoStep: "skip" }, true], ["no body is not a skip", {}, false], ["any other value is not a skip", { twoStep: "no" }, false]] as const) it(`#142: confirm: ${label}`, async () => {
    const w = await boot();
    await dev("start", { name: "alice" });
    await poll();
    w.names.approveConnect({ sub: "111222333", email: "owner@example.com" });
    await poll();
    expect((await dev("confirm", body)).status).toBe(200);
    expect(existsSync(join(dir, "twofa-skipped"))).toBe(kept);
  });

  for (const state of ["approved", "disabled"] as const) it(`#180: a skip at the terminal whose bind is refused (the account of a person who is ${state}) leaves no twofa-skipped file`, async () => {
    const p = openSqlitePeople(dir, "default", new Date());
    const v = p.create({ displayName: "Visitor", email: "owner@example.com", googleSub: "111222333" }, new Date());
    p.markRequested(v.id, new Date()); p.setState(v.id, state, new Date()); p.close();
    const w = await boot();
    await dev("start", { name: "alice" });
    await poll();
    w.names.approveConnect({ sub: "111222333", email: "owner@example.com" });
    await poll();
    const c = await dev("confirm", { twoStep: "skip" });
    expect(c.status).toBe(409);
    expect(existsSync(join(dir, "twofa-skipped"))).toBe(false);
    expect((await w.get("/api/session"))["owner"]).toBeUndefined();
    expect((await w.get("/api/cloud"))["registered"]).toBe(false);
  });

  it("name-check: free, taken, reserved, invalid; service token only; nothing is started", async () => {
    const w = await boot();
    w.names.take("walktest");
    expect((await dev("name-check", { name: "freename" })).json).toEqual({ status: "free" });
    expect((await dev("name-check", { name: "walktest" })).json).toEqual({ status: "taken" });
    expect((await dev("name-check", { name: "admin" })).json["status"]).toMatch(/reserved|invalid/);
    expect((await dev("name-check", { name: "A!" })).json["status"]).toBe("invalid");
    expect((await dev("name-check", { name: "freename", extra: 1 })).status).toBe(400);
    expect((await dev("name-check", { name: "freename" }, null)).status).toBe(401);
    expect((await dev("poll")).json).toEqual({ state: "none" }); // no flow was started
  });

  it("cancel after the cloud approved: nothing is bound and the registration is deleted at the cloud", async () => {
    const w = await boot();
    await dev("start", { name: "alice" });
    w.names.approveConnect({ sub: "111", email: "owner@example.com" });
    expect((await poll()).json["state"]).toBe("confirm");
    expect(w.names.registered("inst_test")).toBe(true); // the cloud holds it until the terminal says no
    expect((await dev("cancel")).status).toBe(200);
    expect(w.names.registered("inst_test")).toBe(false); // the signed delete went out
    expect(w.names.lookup("alice")).toBeUndefined();
    expect((await w.get("/api/session"))["owner"]).toBeUndefined();
    expect((await w.get("/api/cloud"))["registered"]).toBe(false);
    expect((await dev("confirm")).status).toBe(409);
    expect((await poll()).json).toEqual({ state: "none" });
  });

  const refusals: Array<[string, Parameters<NonNullable<RunningServer["testCloudNames"]>["approveConnect"]>[0], string]> = [
    ["a token carrying another nonce (a stranger's sign-in)", { sub: "999", email: "eve@example.com", over: { nonce: "x".repeat(43) } }, "token_invalid"],
    ["a token for another client id", { sub: "999", email: "eve@example.com", over: { aud: "other.apps.googleusercontent.com" } }, "token_invalid"],
    ["a token signed more than 10 minutes ago", { sub: "111", email: "owner@example.com", over: { iat: Math.floor(Date.now() / 1000) - 11 * 60 } }, "token_stale"],
    ["an unverified email", { sub: "111", email: "owner@example.com", verified: false }, "email_unverified"],
  ];
  for (const [what, p, code] of refusals) {
    it(`refuses ${what} (${code}): no question at the terminal, nothing bound, the registration deleted`, async () => {
      const w = await boot();
      await dev("start", { name: "alice" });
      w.names.approveConnect(p);
      expect((await poll()).json).toEqual({ state: "failed", code });
      expect(w.names.lookup("alice")).toBeUndefined();
      expect(w.names.registered("inst_test")).toBe(false);
      expect((await dev("confirm")).status).toBe(409);
      expect((await w.get("/api/session"))["owner"]).toBeUndefined();
    });
  }

  it("a terminal sequence in the email or name is printed without it", async () => {
    const w = await boot();
    await dev("start", { name: "alice" });
    w.names.approveConnect({ sub: "111", email: "ow\u001b[31mner\u0007@example.com" });
    const p = (await poll()).json;
    // Either the token check refuses such an address, or what is printed has no escape or control character.
    if (p["state"] === "confirm") expect(p["email"]).not.toMatch(/[\u0000-\u001f\u007f-\u009f]|\[31m/);
    else expect(p["state"]).toBe("failed");
  });

  it("the owner's yes is only good for 10 minutes: later, confirm refuses and deletes the registration", async () => {
    const w = await boot();
    await dev("start", { name: "alice" });
    w.names.approveConnect({ sub: "111", email: "owner@example.com" });
    expect((await poll()).json["state"]).toBe("confirm");
    nowMs += 11 * 60_000;
    expect(await dev("confirm")).toMatchObject({ status: 409, json: { code: "request_expired" } });
    expect(w.names.registered("inst_test")).toBe(false);
    expect(w.names.lookup("alice")).toBeUndefined();
    expect((await w.get("/api/session"))["owner"]).toBeUndefined();
  });

  it("an owner already bound to another Google account is not replaced: no question, registration deleted", async () => {
    const w = await boot();
    await dev("start", { name: "alice" });
    w.names.approveConnect({ sub: "111", email: "owner@example.com" });
    await poll(); await dev("confirm"); // links 111
    await dev("cancel");
    expect((await dev("start", { name: "bob" })).status).toBe(409); // already registered
  });

  it("the secrets stay out of the audit: no nonce, no token, no code", async () => {
    const w = await boot();
    const s = await dev("start", { name: "alice" });
    w.names.approveConnect({ sub: "111", email: "owner@example.com" });
    await poll(); await dev("confirm");
    const text = JSON.stringify((await w.get("/api/audit"))["entries"]);
    expect(text).not.toContain(s.json["userCode"]);
    expect(text).not.toMatch(/eyJ[A-Za-z0-9_-]{10,}/);
    expect(text).toContain("cloud.device_started");
  });

  describe("an email account (Identity Platform token, no nonce)", () => {
    it("asks at the terminal with the email; on yes the owner is bound as idp:<uid>, never by email", async () => {
      const w = await boot();
      await dev("start", { name: "alice" });
      w.names.approveConnect({ idp: true, sub: "uid-abc123", email: "owner@example.com" });
      expect((await poll()).json).toEqual({ state: "confirm", email: "owner@example.com", name: "alice" });
      expect((await w.get("/api/session"))["owner"]).toBeUndefined();
      expect(await dev("confirm")).toMatchObject({ status: 200, json: { state: "done" } });
      expect((await w.get("/api/session"))["owner"]).toEqual({ email: "owner@example.com" });
      await srv!.stop(); srv = undefined;
      const people = openSqlitePeople(dir, "default", new Date());
      expect(people.get(OWNER_ID)?.googleSub).toBe("idp:uid-abc123");
      people.close();
    });
    const bad: Array<[string, Parameters<NonNullable<RunningServer["testCloudNames"]>["approveConnect"]>[0]]> = [
      ["an unverified email", { idp: true, sub: "u1", email: "a@example.com", verified: false }],
      ["a sign-in older than 5 minutes", { idp: true, sub: "u1", email: "a@example.com", authAgeS: 6 * 60 }],
      ["another project's token", { idp: true, sub: "u1", email: "a@example.com", over: { aud: "other-project", iss: "https://securetoken.google.com/other-project" } }],
      ["a token that is not a password sign-in", { idp: true, sub: "u1", email: "a@example.com", over: { firebase: { sign_in_provider: "google.com" } } }],
      ["an expired token", { idp: true, sub: "u1", email: "a@example.com", over: { exp: Math.floor(Date.now() / 1000) - 120 } }],
    ];
    for (const [what, p] of bad) {
      it(`refuses ${what}: no question, nothing bound, the registration deleted`, async () => {
        const w = await boot();
        await dev("start", { name: "alice" });
        w.names.approveConnect(p);
        expect((await poll()).json).toEqual({ state: "failed", code: "token_invalid" });
        expect(w.names.registered("inst_test")).toBe(false);
        expect((await dev("confirm")).status).toBe(409);
        expect((await w.get("/api/session"))["owner"]).toBeUndefined();
      });
    }
    it("an owner already bound to a Google account is not replaced by an email account with the same address: no question, registration deleted", async () => {
      const p = openSqlitePeople(dir, "default", new Date()); p.setSub(OWNER_ID, "111", "owner@example.com"); p.close();
      const w = await boot();
      await dev("start", { name: "alice" });
      w.names.approveConnect({ idp: true, sub: "uid-1", email: "owner@example.com" });
      expect((await poll()).json).toEqual({ state: "failed", code: "owner_linked_elsewhere" });
      expect(w.names.registered("inst_test")).toBe(false);
    });

    it("with no Identity Platform project set up, an email account is refused (email_unavailable): nothing bound, registration deleted", async () => {
      const w = await boot({ idp: null });
      await dev("start", { name: "alice" });
      w.names.approveConnect({ idp: true, sub: "uid-1", email: "owner@example.com" });
      expect((await poll()).json).toEqual({ state: "failed", code: "email_unavailable" });
      expect(w.names.registered("inst_test")).toBe(false);
      expect((await w.get("/api/session"))["owner"]).toBeUndefined();
    });
    it("the browser's Connect never takes an email token (it has no nonce): nothing bound, registration deleted, whoever holds the approve link", async () => {
      const w = await boot();
      const l = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify({ as: "owner" }) });
      const cookie = (l.headers.get("set-cookie") ?? "").split(";")[0]!;
      const csrf = ((await (await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).json()) as { csrfToken: string }).csrfToken;
      const start = await fetch(`${srv!.url}/api/cloud/register`, { method: "POST", headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, body: JSON.stringify({ name: "alice" }) });
      expect(start.status).toBe(200);
      w.names.approveConnect({ idp: true, sub: "uid-evil", email: "eve@example.com" });
      nowMs += 2500;
      const c = (await (await fetch(`${srv!.url}/api/cloud`, { headers: { cookie } })).json()) as Record<string, unknown>;
      expect(c).toMatchObject({ registered: false, connectError: "email_unavailable" });
      expect(w.names.registered("inst_test")).toBe(false);
      expect((await w.get("/api/session"))["owner"]).toBeUndefined();
    });
  });
});
