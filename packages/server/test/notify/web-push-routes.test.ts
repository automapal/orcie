// Q102 #1444 1b [automapal-orcie-be-4]: /api/me/push. A member subscribes a browser, which turns the web-push channel on. Only the
// VAPID public key comes back, never the private key. What the browser sends is checked, and a member can drop only their own
// subscription. Disabling a member drops their subscriptions.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";

let srv: RunningServer | undefined; let dir = "";
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
type S = { cookie: string; csrf: string; id: string };
const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
const call = async (s: S, method: string, path: string, body?: unknown) => {
  const r = await fetch(`${srv!.url}${path}`, { method, headers: { cookie: s.cookie, "x-csrf-token": s.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  return { status: r.status, text, body: (text ? JSON.parse(text) : undefined) as any };
};
async function login(as: unknown): Promise<S> {
  const r = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify(as) });
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const me = (await (await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).json()) as any;
  return { cookie, csrf: me.csrfToken, id: me.personId };
}

// RFC 8291 Appendix A's user agent keys: a real P-256 point and a 16-byte auth secret.
const P256DH = "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4";
const AUTH = "BTBZMqHH6r4Tts7J_aSIgg";
const sub = (i: number) => ({ endpoint: `https://push.example.com/send/${i}`, expirationTime: null, keys: { p256dh: P256DH, auth: AUTH } });

async function setup() {
  dir = mkdtempSync(join(tmpdir(), "orcie-pushroutes-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true });
  const owner = await login({ as: "owner" });
  const mia = await login({ as: "person", email: "mia@example.com" });
  expect((await call(owner, "PATCH", `/api/people/${mia.id}`, { state: "approved" })).status).toBe(200);
  const kit = await login({ as: "person", email: "kit@example.com" });
  expect((await call(owner, "PATCH", `/api/people/${kit.id}`, { state: "approved" })).status).toBe(200);
  return { owner, mia, kit };
}

describe("Q102 /api/me/push", { timeout: 30_000 }, () => {
  it("gives the public key only, subscribes a browser, turns the channel on and audits it", async () => {
    const { owner, mia } = await setup();
    const g = await call(mia, "GET", "/api/me/push");
    expect(g.status).toBe(200);
    expect(g.body).toEqual({ publicKey: expect.any(String), count: 0 });
    const d = (JSON.parse(readFileSync(join(dir, "web-push-vapid.json"), "utf8")) as { d: string }).d;
    expect(g.text).not.toContain(d);
    expect((await call(owner, "GET", "/api/me/push")).body.publicKey).toBe(g.body.publicKey); // one key pair per server
    const p = await call(mia, "PUT", "/api/me/push", sub(1));
    expect(p).toMatchObject({ status: 200, body: { count: 1 } });
    expect(p.text).not.toContain(d);
    const ch = ((await call(mia, "GET", "/api/me/notifications")).body.channels as Array<{ id: string; on: boolean }>).find((c) => c.id === "web-push");
    expect(ch?.on).toBe(true);
    const audit = (await call(owner, "GET", "/api/audit?kind=push.subscribed")).body.entries as Array<{ detail: string }>;
    expect(audit.map((e) => e.detail)).toEqual([`${mia.id} push.example.com`]);
    expect(JSON.stringify((await call(owner, "GET", "/api/audit")).body)).not.toContain(d);
  });

  it("refuses a subscription that is not the browser's shape or has a bad endpoint or keys", async () => {
    const { mia } = await setup();
    const bad = [
      {}, [], { endpoint: sub(1).endpoint }, { ...sub(1), extra: 1 }, { ...sub(1), expirationTime: 5 },
      { ...sub(1), endpoint: "http://push.example.com/x" }, { ...sub(1), endpoint: "https://u:p@push.example.com/x" },
      { ...sub(1), keys: { p256dh: P256DH } }, { ...sub(1), keys: { p256dh: AUTH, auth: AUTH } }, { ...sub(1), keys: { p256dh: P256DH, auth: P256DH } },
      { ...sub(1), keys: { p256dh: P256DH, auth: AUTH, x: 1 } },
    ];
    for (const b of bad) expect((await call(mia, "PUT", "/api/me/push", b)).status, JSON.stringify(b)).toBe(400);
    expect((await call(mia, "GET", "/api/me/push")).body.count).toBe(0);
  });

  it("lets a member drop only their own browser", async () => {
    const { mia, kit } = await setup();
    await call(mia, "PUT", "/api/me/push", sub(1));
    expect((await call(kit, "DELETE", "/api/me/push", { endpoint: sub(1).endpoint })).body).toEqual({ count: 0 });
    expect((await call(mia, "GET", "/api/me/push")).body.count).toBe(1);
    expect((await call(mia, "DELETE", "/api/me/push", { endpoint: sub(1).endpoint, x: 1 })).status).toBe(400);
    expect((await call(mia, "DELETE", "/api/me/push", { endpoint: sub(1).endpoint })).body).toEqual({ count: 0 });
  });

  it("is not there for someone who is not approved, and disabling a member drops their browsers", async () => {
    const { owner, mia } = await setup();
    const ned = await login({ as: "person", email: "ned@example.com" });
    expect((await call(ned, "GET", "/api/me/push")).status).toBe(404);
    expect((await call(ned, "PUT", "/api/me/push", sub(9))).status).toBe(404);
    await call(mia, "PUT", "/api/me/push", sub(1));
    expect((await call(owner, "PATCH", `/api/people/${mia.id}`, { state: "disabled" })).status).toBe(200);
    expect((await call(owner, "PATCH", `/api/people/${mia.id}`, { state: "approved" })).status).toBe(200);
    const again = await login({ as: "person", email: "mia@example.com" });
    expect((await call(again, "GET", "/api/me/push")).body.count).toBe(0);
  });
});
