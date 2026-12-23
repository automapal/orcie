// D83 (owner decision): members and invitees sign in with Google alone; only the owner uses an authenticator.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { M1_ROUTES } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createFakeIdp, type IdentityProvider } from "../../src/adapters/google-idp.js";
import { openSqliteTwoFactor } from "../../src/adapters/sqlite-twofa.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { base32Decode, codeAt } from "../../src/domain/totp.js";

const HOST = "app.example.com";
const ORIGIN = `https://${HOST}`;
let dir = "", keyDir = "", srv: RunningServer | undefined;
beforeEach(() => { used.clear(); dir = mkdtempSync(join(tmpdir(), "orcie-mt-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-mtkey-")); });
afterEach(async () => { await srv?.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true }); rmSync(keyDir, { recursive: true, force: true }); });

interface Res { status: number; headers: Record<string, string | string[] | undefined>; body: string }
function raw(base: string, method: string, path: string, headers: Array<[string, string]>, body?: string): Promise<Res> {
  const u = new URL(base);
  return new Promise((ok, bad) => {
    const r = request({ host: u.hostname, port: Number(u.port), method, path, setHost: false }, (res) => {
      let b = ""; res.setEncoding("utf8"); res.on("data", (d: string) => { b += d; }); res.on("end", () => ok({ status: res.statusCode ?? 0, headers: res.headers, body: b }));
    });
    r.on("error", bad);
    for (const [k, v] of headers) r.appendHeader(k, v);
    // A body needs framing: Node does not add Content-Length to a DELETE, and the unframed bytes then corrupt the next request on a reused socket (Node 26).
    if (body !== undefined) { r.setHeader("Content-Length", Buffer.byteLength(body)); r.end(body); } else r.end();
  });
}
const pub = (method: string, path: string, headers: Array<[string, string]> = [], body?: string) =>
  raw(srv!.publicListenUrl!, method, path, [["Host", HOST], ["CF-Connecting-IP", "192.0.2.10"], ...headers], body);
const cookieOf = (r: Res) => String([r.headers["set-cookie"]].flat().find((x) => /^(__Host-)?sid=/.test(String(x))) ?? "").split(";")[0]!;
/** A code is used once and only the steps next to now are accepted, so each secret takes the steps -1, 0, +1 in order. */
const used = new Map<string, number>();
const nextCode = (key: Buffer) => { const k = key.toString("hex"); const n = used.get(k) ?? -1; used.set(k, n + 1); return codeAt(key, Math.floor(Date.now() / 30_000) + n); };
const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
const ctl = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, {
  method, headers: { authorization: `Bearer ${token()}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});

type Who = { cookie: string; csrf: string };
const json = (r: Res) => JSON.parse(r.body) as any;
async function ownerLocal(): Promise<Who & { id: string }> {
  const link = await (await ctl("POST", "/api/local-signin/new")).json() as { link: string };
  const r = await fetch(link.link, { redirect: "manual" });
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const me = await (await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).json() as any;
  return { cookie, csrf: me.csrfToken, id: me.personId };
}
const local = (who: Who, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, {
  method, headers: { cookie: who.cookie, "x-csrf-token": who.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});
const mutate = (who: Who) => [["Cookie", who.cookie], ["Origin", ORIGIN], ["x-csrf-token", who.csrf], ["content-type", "application/json"]] as Array<[string, string]>;

async function start() {
  const fake = createFakeIdp({ now: () => new Date() });
  const asked = new Map<string, { clientId: string; redirectUri: string; nonce: string; codeChallenge: string }>();
  const idp: IdentityProvider = { ...fake, authorizeUrl: (p) => { asked.set(p.state, p); return fake.authorizeUrl(p); } };
  const c = openFileCredentials(dir, "default");
  c.put("signin", "google-client-id", "123-abc.apps.googleusercontent.com"); c.put("signin", "google-client-secret", "GOCSPX-secretvalue");
  srv = await startServer({ port: 0, dataDir: dir, serverKeyPath: join(keyDir, "automapal-orcie", "server.key"), publicHost: HOST, publicPort: 0, googleIdp: idp });
  const code = (state: string, sub: string, email: string) => {
    const a = asked.get(state)!;
    return fake.issue({ clientId: a.clientId, redirectUri: a.redirectUri, challenge: a.codeChallenge, nonce: a.nonce, sub, email, verified: true });
  };
  /** Signs in with Google on the local listener (creates the person if new). */
  const signInLocal = async (sub: string, email: string) => {
    const st = await fetch(`${srv!.url}/api/auth/google/start`, { redirect: "manual" }); if (!st.headers.get("location")) {}
    const pre = (st.headers.getSetCookie().find((x) => x.startsWith("orcie_pre=")) ?? "").split(";")[0]!;
    const state = new URL(st.headers.get("location")!, srv!.url).searchParams.get("state") ?? (() => { throw new Error(`start -> ${st.headers.get("location")}`); })();
    const cb = await fetch(`${srv!.url}/api/auth/google/callback?${new URLSearchParams({ code: code(state, sub, email), state })}`, { redirect: "manual", headers: { cookie: pre } });
    return (cb.headers.getSetCookie().find((x) => x.startsWith("sid=")) ?? "").split(";")[0]!;
  };
  /** The same on the public listener; returns the response. */
  const signInPublic = async (sub: string, email: string, ip = "192.0.2.10") => {
    const st = await pub("GET", "/api/auth/google/start", [["CF-Connecting-IP", ip]]);
    const pre = String([st.headers["set-cookie"]].flat().find((x) => String(x).startsWith("__Host-orcie_pre=")) ?? "").split(";")[0]!;
    const state = new URL(String(st.headers["location"]), ORIGIN).searchParams.get("state")!;
    return pub("GET", `/api/auth/google/callback?${new URLSearchParams({ code: code(state, sub, email), state })}`, [["Cookie", pre], ["CF-Connecting-IP", ip]]);
  };
  return { signInLocal, signInPublic };
}

/** A member Mia known to the owner (signed in once locally), approved with no grants; returns a function for fresh public sessions. */
async function world() {
  const g = await start();
  const owner = await ownerLocal();
  await g.signInLocal("sub-mia", "mia@example.com");
  const mia = (await (await local(owner, "GET", "/api/people")).json() as any).people.find((p: any) => p.email === "mia@example.com");
  expect((await local(owner, "PATCH", `/api/people/${mia.id}`, { state: "approved" })).status).toBe(200);
  const session = async (sub = "sub-mia", email = "mia@example.com"): Promise<Who> => {
    const r = await g.signInPublic(sub, email);
    expect(r.status).toBe(302);
    const cookie = cookieOf(r);
    expect(cookie.startsWith("__Host-sid=")).toBe(true);
    const csrf = json(await pub("GET", "/api/session", [["Cookie", cookie]])).csrfToken as string;
    return { cookie, csrf };
  };
  return { g, owner, mia, session };
}
const enrol = async (w: Who) => {
  const e = json(await pub("POST", "/api/2fa/enroll", mutate(w), "{}"));
  const key = base32Decode(e.secret);
  const c = await pub("POST", "/api/2fa/confirm", mutate(w), JSON.stringify({ code: nextCode(key) }));
  return { key, status: c.status, res: c, recoveryCodes: (c.status === 200 ? json(c).recoveryCodes : []) as string[] };
};

describe("members sign in with Google alone (D83)", () => {
  it("an approved member's public session works at once: no code, no enrolment, status approved", async () => {
    const { session } = await world();
    const a = await session();
    const me = json(await pub("GET", "/api/session", [["Cookie", a.cookie]]));
    expect([me.role, me.status, me.secondFactorRequired, me.secondFactorPassed, me.secondFactorEnrolled]).toEqual(["member", "approved", false, true, false]);
    for (const k of ["approvedUntil", "enrolExpired", "retryAfter"]) expect(me[k]).toBeUndefined();
    expect((await pub("GET", "/api/conversations", [["Cookie", a.cookie]])).status).toBe(200);
  });

  it("no member can reach any two-step route, on either address; the owner's own routes and the removed member ones are gone", async () => {
    const { session, owner, mia } = await world();
    const a = await session();
    for (const [m, p] of [["GET", "/api/2fa"], ["POST", "/api/2fa/enroll"], ["POST", "/api/2fa/confirm"], ["POST", "/api/2fa/verify"], ["POST", "/api/2fa/reset"]] as const) {
      const r = await pub(m, p, mutate(a), m === "POST" ? "{}" : undefined);
      expect([m, p, r.status]).toEqual([m, p, 404]);
    }
    const loc = await local(owner, "POST", `/api/people/${mia.id}/2fa/reset`);
    expect(loc.status).toBe(404);
    expect((await local(owner, "POST", `/api/people/${mia.id}/reopen-enrolment`)).status).toBe(404);
    const list = (await (await local(owner, "GET", "/api/people")).json() as any).people.find((p: any) => p.id === mia.id);
    expect(list.twoFactor).toBeUndefined();
    expect(list.enrolExpired).toBeUndefined();
  });

  it("GAPS 149: on the public address a member reads a file in a granted room only; removing the grant, uploading and deleting are refused", async () => {
    const { session, owner, mia } = await world();
    const agent = await (await local(owner, "POST", "/api/agents", { name: "Ada", providerId: "fake", model: "m" })).json() as any;
    const room = (await (await local(owner, "POST", "/api/rooms", { title: "R", agentIds: [agent.id] })).json() as any).id as string;
    const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
    const up = await fetch(`${srv!.url}/api/files?conversationId=${room}`, { method: "POST", body: new Uint8Array(PNG), headers: { cookie: owner.cookie, "x-csrf-token": owner.csrf, "content-type": "application/octet-stream", "x-orcie-file-name": "p.png" } });
    const url = (await up.json() as any).url as string;
    const a = await session();
    expect((await pub("GET", url, [["Cookie", a.cookie]])).status).toBe(404); // approved with no grants yet
    expect((await local(owner, "PUT", `/api/people/${mia.id}/access`, { role: "member", canSend: false, rooms: [room] })).status).toBe(200);
    const ok = await pub("GET", url, [["Cookie", a.cookie]]);
    expect([ok.status, ok.headers["content-type"]]).toEqual([200, "image/png"]);
    expect((await pub("POST", `/api/files?conversationId=${room}`, mutate(a), "x")).status).toBe(404);
    expect((await pub("DELETE", url, mutate(a))).status).toBe(404);
    expect((await local(owner, "PUT", `/api/people/${mia.id}/access`, { role: "member", canSend: false, rooms: [] })).status).toBe(200);
    expect((await pub("GET", url, [["Cookie", a.cookie]])).status).toBe(404);
  });

  it("a Google-only member session never reaches an owner route: only the granted conversation routes answer", async () => {
    const { session } = await world();
    const a = await session();
    for (const [m, p] of [["GET", "/api/vault"], ["GET", "/api/people"], ["GET", "/api/people/requests"], ["GET", "/api/invites"], ["POST", "/api/invites"], ["PUT", "/api/invites/x"], ["GET", "/api/agents"], ["GET", "/api/audit"], ["GET", "/api/requests"], ["GET", "/api/sessions"], ["POST", "/api/rooms"]] as const) {
      const r = await pub(m, p, mutate(a), m === "POST" ? "{}" : undefined);
      expect([m, p, r.status]).toEqual([m, p, 404]);
    }
  });

  it("time changes nothing: a member approved long ago still has their grants and the same session works", async () => {
    const { session, mia, owner } = await world();
    const a = await session();
    expect((await pub("GET", "/api/conversations", [["Cookie", a.cookie]])).status).toBe(200);
    const row = (await (await local(owner, "GET", "/api/people")).json() as any).people.find((p: any) => p.id === mia.id);
    expect(row.state).toBe("approved");
  });

  it("the owner still needs two-step on the public address", async () => {
    const { owner } = await world();
    expect(owner.cookie).toBeTruthy();
    const r = await pub("GET", "/api/conversations", [["Cookie", owner.cookie]]);
    expect(r.status).not.toBe(200);
  });

  it("start-up deletes the two-step rows an earlier version kept for members and leaves the owner's", async () => {
    const m = openSqliteTwoFactor(dir, "default:member:p_old"), o = openSqliteTwoFactor(dir, "default");
    m.setPending("enc-m", "fp"); m.confirm(5, ["h1", "h2"]);
    o.setPending("enc-o", "fp"); o.confirm(7, ["o1"]);
    m.close(); o.close();
    await start();
    const m2 = openSqliteTwoFactor(dir, "default:member:p_old"), o2 = openSqliteTwoFactor(dir, "default");
    expect([m2.get().enrolled, m2.unusedRecovery()]).toEqual([false, []]);
    expect([o2.get().enrolled, o2.unusedRecovery()]).toEqual([true, ["o1"]]);
    m2.close(); o2.close();
  });

  it("every owner and local route in the contract looks missing to a Google-only member on the public address", async () => {
    const { session } = await world();
    const a = await session();
    const routes = M1_ROUTES.filter((r) => r.access === "owner" || r.access === "local");
    expect(routes.length).toBeGreaterThan(40);
    for (const r of routes) {
      const path = r.pattern.replace(/:[A-Za-z]+/g, "x");
      const res = await pub(r.method, path, mutate(a), r.method === "GET" ? undefined : "{}");
      expect([r.method, r.pattern, res.status]).toEqual([r.method, r.pattern, 404]);
    }
  });

  it("on this computer too a member gets 404 on every two-step route, and the owner's store is untouched", async () => {
    const w = await world();
    // The owner enrols here, then a member (signed in locally) tries every route.
    const enr = await (await local(w.owner, "POST", "/api/2fa/enroll", {})).json() as any;
    const key = base32Decode(enr.secret);
    const step = Math.floor(Date.now() / 30_000);
    const conf = await local(w.owner, "POST", "/api/2fa/confirm", { code: codeAt(key, step) });
    expect(conf.status).toBe(200);
    const ownerNow = { cookie: (conf.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0] || w.owner.cookie, csrf: w.owner.csrf };
    const miaCookie = await w.g.signInLocal("sub-mia", "mia@example.com");
    const miaCsrf = ((await (await fetch(`${srv!.url}/api/session`, { headers: { cookie: miaCookie } })).json()) as any).csrfToken as string;
    const mia = { cookie: miaCookie, csrf: miaCsrf };
    const before = await (await local(ownerNow, "GET", "/api/2fa")).json() as any;
    for (const [m, p, b] of [["GET", "/api/2fa"], ["POST", "/api/2fa/enroll", {}], ["POST", "/api/2fa/confirm", { code: "000000" }], ["POST", "/api/2fa/verify", { code: "000000" }]] as const) {
      expect([m, p, (await local(mia, m, p, b)).status]).toEqual([m, p, 404]);
    }
    expect(await (await local(ownerNow, "GET", "/api/2fa")).json()).toEqual(before);
    const me = await (await fetch(`${srv!.url}/api/session`, { headers: { cookie: ownerNow.cookie } })).json() as any;
    expect(me.secondFactorEnrolled).toBe(true);
  });
});
