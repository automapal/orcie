import { createRequire } from "node:module";
// D115: co-owners. An owner invite makes a second owner who must enrol their own authenticator, on every address, and who can't do what only the first owner can.
import { base32Decode, codeAt } from "../../src/domain/totp.js";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createFakeIdp, type IdentityProvider } from "../../src/adapters/google-idp.js";
import { openSqlitePeople } from "../../src/adapters/sqlite-people.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";

const HOST = "app.example.com";
const ORIGIN = `https://${HOST}`;
let dir = "", keyDir = "", srv: RunningServer | undefined;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-mp-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-mpkey-")); });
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
  raw(srv!.publicListenUrl!, method, path, [["Host", HOST], ...(headers.some(([k]) => k === "CF-Connecting-IP") ? [] : [["CF-Connecting-IP", "192.0.2.10"] as [string, string]]), ...headers], body);
const cookieOf = (r: Res) => String([r.headers["set-cookie"]].flat().find((x) => /^(__Host-)?sid=/.test(String(x))) ?? "").split(";")[0]!;
const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
const ctl = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, {
  method, headers: { authorization: `Bearer ${token()}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});
type Who = { cookie: string; csrf: string };
const json = (r: Res) => JSON.parse(r.body) as any;
async function ownerLocal(): Promise<Who> {
  const link = await (await ctl("POST", "/api/local-signin/new")).json() as { link: string };
  const r = await fetch(link.link, { redirect: "manual" });
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const me = await (await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).json() as any;
  return { cookie, csrf: me.csrfToken };
}
const local = (who: Who, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, {
  method, headers: { cookie: who.cookie, "x-csrf-token": who.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});

let nowMs = Date.now();
const DAY = 86_400_000;
async function world(passwordSecondFactor = false) {
  nowMs = Date.now();
  const fake = createFakeIdp({ now: () => new Date(nowMs) });
  const asked = new Map<string, { clientId: string; redirectUri: string; nonce: string; codeChallenge: string }>();
  const idp: IdentityProvider = { ...fake, authorizeUrl: (p) => { asked.set(p.state, p); return fake.authorizeUrl(p); } };
  const c = openFileCredentials(dir, "default");
  c.put("signin", "google-client-id", "123-abc.apps.googleusercontent.com"); c.put("signin", "google-client-secret", "GOCSPX-secretvalue");
  srv = await startServer({ port: 0, dataDir: dir, enforceDailyLimits: true, serverKeyPath: join(keyDir, "automapal-orcie", "server.key"), publicHost: HOST, publicPort: 0, googleIdp: idp, ownerEmail: "Boss@Example.com", ...(passwordSecondFactor ? { passwordSecondFactor: true } : {}), clock: { now: () => new Date(nowMs) }, sessionIdleMs: 400 * DAY, sessionMaxMs: 400 * DAY });
  const signIn = async (sub: string, email: string, ip = "192.0.2.10", verified = true, join?: string, between?: () => Promise<void>) => {
    const st = await pub("GET", `/api/auth/google/start${join ? `?join=${join}` : ""}`, [["CF-Connecting-IP", ip]]);
    const pre = String([st.headers["set-cookie"]].flat().find((x) => String(x).startsWith("__Host-orcie_pre=")) ?? "").split(";")[0]!;
    const state = new URL(String(st.headers["location"]), ORIGIN).searchParams.get("state")!;
    const a = asked.get(state)!;
    const code = fake.issue({ clientId: a.clientId, redirectUri: a.redirectUri, challenge: a.codeChallenge, nonce: a.nonce, sub, email, verified });
    await between?.();
    return pub("GET", `/api/auth/google/callback?${new URLSearchParams({ code, state })}`, [["Cookie", pre], ["CF-Connecting-IP", ip]]);
  };
  const signInLocal = async (sub: string, email: string) => {
    const st = await fetch(`${srv!.url}/api/auth/google/start`, { redirect: "manual" });
    const pre = (st.headers.getSetCookie().find((x) => x.startsWith("orcie_pre=")) ?? "").split(";")[0]!;
    const state = new URL(st.headers.get("location")!, srv!.url).searchParams.get("state")!;
    const a = asked.get(state)!;
    const code = fake.issue({ clientId: a.clientId, redirectUri: a.redirectUri, challenge: a.codeChallenge, nonce: a.nonce, sub, email, verified: true });
    await fetch(`${srv!.url}/api/auth/google/callback?${new URLSearchParams({ code, state })}`, { redirect: "manual", headers: { cookie: pre } });
  };
  const owner = await ownerLocal();
  const people = async () => (await (await local(owner, "GET", "/api/people")).json() as any).people as any[];
  const requests = async () => (await (await local(owner, "GET", "/api/people/requests")).json() as any);
  return { signIn, signInLocal, owner, requests, people };
}
const sessionOf = async (cookie: string) => json(await pub("GET", "/api/session", [["Cookie", cookie]]));




type W = Awaited<ReturnType<typeof world>>;
const mkLink = async (w: W, body: Record<string, unknown> = {}) => (await local(w.owner, "POST", "/api/invite-links", body));
const tokenOf = (url: string) => url.split("/join/")[1]!;
const PW = "correct horse battery";
const localPost = (path: string, body: unknown) => fetch(`${srv!.url}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const sidOfRes = (r: Response) => (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
const whoOf = async (cookie: string): Promise<Who> => ({ cookie, csrf: ((await (await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).json()) as any).csrfToken });
const stepNow = () => Math.floor(nowMs / 30_000);
const fresh = (key: Buffer) => { nowMs += 31_000; return codeAt(key, stepNow()); };
const auditKinds = async (w: W) => ((await (await local(w.owner, "GET", "/api/audit")).json() as any).entries as any[]);

/** A co-owner joined by an owner link with a password, on the Mac; returns them before and after enrolling. */
async function coOwner(w: W, email: string) {
  const made = await mkLink(w, { role: "owner" });
  expect(made.status).toBe(201);
  const t = tokenOf(((await made.json()) as any).url);
  const j = await localPost(`/api/join/${t}/password`, { email, password: PW });
  expect(j.status).toBe(201);
  const held = await whoOf(sidOfRes(j));
  return { held, id: ((await w.people()).find((p) => p.email === email) as any).id as string };
}
async function enrol(who: Who) {
  const en = (await (await local(who, "POST", "/api/2fa/enroll", {})).json()) as any;
  const key = base32Decode(en.secret);
  const conf = await local(who, "POST", "/api/2fa/confirm", { code: codeAt(key, stepNow()) });
  expect(conf.status).toBe(200);
  const passed = await whoOf(sidOfRes(conf));
  return { key, passed, codes: ((await conf.json()) as any).recoveryCodes as string[] };
}

describe("D115 co-owners", () => {
  it("an owner link is single-use and asks no one: more uses or letInWithoutAsking is bad_grants; a plain owner link works", async () => {
    const w = await world();
    for (const extra of [{ uses: 2 }, { letInWithoutAsking: true }, { rooms: ["x"] }]) {
      const r = await mkLink(w, { role: "owner", ...extra });
      expect([r.status, ((await r.json()) as any).code]).toEqual([400, "bad_grants"]);
    }
    expect((await mkLink(w, { role: "owner" })).status).toBe(201);
    const inv = await local(w.owner, "POST", "/api/invites", { email: "co@example.com", role: "owner" });
    expect(inv.status).toBe(201);
    expect((await auditKinds(w)).map((e) => e.kind)).toContain("invite.link_created");
  });

  it("a co-owner is held until their own authenticator passes, on the Mac's loopback too, and then reaches the owner's routes", async () => {
    const w = await world();
    const c = await coOwner(w, "cora@example.com");
    expect((await local(c.held, "GET", "/api/people")).status).toBe(403);
    expect(((await (await local(c.held, "GET", "/api/people")).json()) as any).code).toBe("second_factor_required");
    const me = (await (await local(c.held, "GET", "/api/session")).json()) as any;
    expect([me.role, me.secondFactorRequired, me.secondFactorPassed, me.secondFactorEnrolled, me.firstOwner]).toEqual(["owner", true, false, false, undefined]);
    const e = await enrol(c.held);
    expect((await local(e.passed, "GET", "/api/people")).status).toBe(200);
    expect(e.codes).toHaveLength(10);
    // The first owner's own session says so; and the co-owner's authenticator is not the first owner's.
    expect(((await (await local(w.owner, "GET", "/api/session")).json()) as any).firstOwner).toBe(true);
    expect(((await (await local(w.owner, "GET", "/api/2fa")).json()) as any).recoveryCodesLeft).toBe(0);
    // A new sign-in is held again until the code.
    const si = await localPost("/api/auth/password", { email: "cora@example.com", password: PW });
    const again = await whoOf(sidOfRes(si));
    expect((await local(again, "GET", "/api/people")).status).toBe(403);
    expect((await local(again, "POST", "/api/2fa/verify", { code: fresh(e.key) })).status).toBe(204);
  });

  it("a co-owner cannot do what only the first owner can: the first owner's Google account, owner invites, the first owner's record", async () => {
    const w = await world();
    const c = await coOwner(w, "dan@example.com");
    const e = await enrol(c.held);
    const refused = async (m: string, p: string, body?: unknown) => { const r = await local(e.passed, m, p, body); return [r.status, ((await r.json().catch(() => ({}))) as any).code]; };
    for (const [m, p, b] of [["POST", "/api/auth/google/unlink", {}], ["POST", "/api/invites", { email: "z@example.com", role: "owner" }], ["POST", "/api/invite-links", { role: "owner" }]] as Array<[string, string, unknown?]>) {
      expect(await refused(m, p, b), `${m} ${p}`).toEqual([403, "first_owner_only"]);
    }
    expect((await refused("PATCH", "/api/people/owner", { state: "disabled" }))[0]).toBe(409); // the first owner's record is not theirs to touch
    expect((await refused("PUT", "/api/people/owner/access", { role: "member", canSend: false, rooms: [] }))[0]).toBe(409);
    expect((await local(w.owner, "GET", "/api/vault")).status).toBe(200); // the first owner still can
    // D114 (owner 2026-12-13: co-owners have full owner permissions): a co-owner past their own authenticator may turn host agents on.
    expect((await local(e.passed, "PUT", "/api/safety/host-agents", { on: true })).status).toBe(200);
    // A co-owner sees and ends only their own sessions.
    const list = (await (await local(e.passed, "GET", "/api/sessions")).json()) as any;
    expect(list.sessions.every((s: any) => s.personId === c.id)).toBe(true);
    const firstOwnerSession = ((await (await local(w.owner, "GET", "/api/sessions")).json()) as any).sessions.find((s: any) => s.personId === "owner");
    expect((await local(e.passed, "POST", `/api/sessions/${firstOwnerSession.id}/revoke`, {})).status).toBe(404);
  });

  it("only the first owner deletes an owner invite; a co-owner still deletes a member invite", async () => {
    const w = await world();
    const c = await coOwner(w, "dan@example.com");
    const e = await enrol(c.held);
    const made = async (who: unknown, role: string, email: string) => { const r = await local(who as any, "POST", "/api/invites", { email, role }); expect(r.status).toBe(201); return ((await r.json()) as any).id as string; };
    const ownerInvite = await made(w.owner, "owner", "olive@example.com");
    const del = await local(e.passed, "DELETE", `/api/invites/${ownerInvite}`);
    expect([del.status, ((await del.json().catch(() => ({}))) as any).code]).toEqual([403, "first_owner_only"]);
    expect((await auditKinds(w)).some((x) => x.kind === "invite.deleted")).toBe(false);
    expect((await local(e.passed, "DELETE", `/api/invites/${await made(e.passed, "member", "mo@example.com")}`)).status).toBe(204);
    expect((await local(w.owner, "DELETE", `/api/invites/${ownerInvite}`)).status).toBe(204);
  });

  it("a co-owner has the owner's permissions: vault, relaxed mode (with their own second step), the cloud name; a member still gets 404", async () => {
    const w = await world();
    const c = await coOwner(w, "dan@example.com");
    const held = await local(c.held, "PUT", "/api/safety/relaxed", { on: true });
    expect(held.status).toBe(403); // before their own second step nothing but the setup works
    const e = await enrol(c.held);
    expect((await local(e.passed, "GET", "/api/vault")).status).toBe(200);
    expect((await local(e.passed, "POST", "/api/cloud/name", { name: "x" })).status).not.toBe(403); // reaches the handler (400 for a bad name)
    expect((await local(e.passed, "PUT", "/api/safety/relaxed", { on: true })).status).toBe(200);
    expect((await local(e.passed, "PUT", "/api/safety/relaxed", { on: false })).status).toBe(200);
    const m = await mkLink(w, { letInWithoutAsking: true, role: "member", canSend: true });
    const j = await localPost(`/api/join/${tokenOf(((await m.json()) as any).url)}/password`, { email: "mia@example.com", password: PW });
    const member = await whoOf(sidOfRes(j));
    for (const [method, path] of [["GET", "/api/vault"], ["PUT", "/api/safety/relaxed"], ["POST", "/api/cloud/name"]] as const) expect((await local(member, method, path, method === "GET" ? undefined : {})).status, `${method} ${path}`).toBe(404);
  });

  it("each action a co-owner takes is audited under their id", async () => {
    const w = await world();
    const c = await coOwner(w, "eli@example.com");
    const e = await enrol(c.held);
    expect((await local(e.passed, "POST", "/api/invite-links", { role: "member" })).status).toBe(201);
    const row = (await auditKinds(w)).find((x) => x.kind === "invite.link_created" && x.detail.includes(`(by ${c.id})`));
    expect(row).toBeTruthy();
    expect((await auditKinds(w)).filter((x) => x.kind === "invite.link_created" && !x.detail.includes("(by "))).not.toHaveLength(0); // the first owner's own stay plain
  });

  it("the first owner demotes a co-owner: sessions end, the authenticator goes; a reset of two-factor clears it too; only the first owner may", async () => {
    const w = await world();
    const a = await coOwner(w, "fay@example.com");
    const ea = await enrol(a.held);
    const b = await coOwner(w, "gus@example.com");
    const eb = await enrol(b.held);
    expect((await local(eb.passed, "POST", `/api/members/${a.id}/two-factor-reset`, {})).status).toBe(403); // not another co-owner's to reset
    expect((await local(eb.passed, "PATCH", `/api/people/${a.id}`, { state: "disabled" })).status).toBe(403);
    expect((await local(w.owner, "POST", `/api/members/${a.id}/two-factor-reset`, {})).status).toBe(204);
    expect((await local(ea.passed, "GET", "/api/people")).status).toBe(401); // sessions ended
    const si = await whoOf(sidOfRes(await localPost("/api/auth/password", { email: "fay@example.com", password: PW })));
    expect(((await (await local(si, "GET", "/api/session")).json()) as any).secondFactorEnrolled).toBe(false); // enrols again
    expect((await local(w.owner, "PUT", `/api/people/${b.id}/access`, { role: "member", canSend: false, rooms: [] })).status).toBe(200);
    expect((await local(eb.passed, "GET", "/api/people")).status).toBe(401);
    expect((await w.people()).find((p) => p.id === b.id).role).toBe("member");
    expect((await auditKinds(w)).map((x) => x.kind)).toEqual(expect.arrayContaining(["owner.created", "owner.demoted", "owner.two_factor_reset"]));
  });

  it("a password member (option A off) has no two-step routes: 404", async () => {
    const w = await world();
    const t = tokenOf(((await (await mkLink(w, { letInWithoutAsking: true })).json()) as any).url);
    const j = await localPost(`/api/join/${t}/password`, { email: "hal@example.com", password: PW });
    const m = await whoOf(sidOfRes(j));
    expect((await local(m, "GET", "/api/2fa")).status).toBe(404);
    expect((await local(m, "POST", "/api/2fa/enroll", {})).status).toBe(404);
  });
});

describe("D115 per-owner direct messages", () => {
  const dmsOf = async (who: Who) => (((await (await local(who, "GET", "/api/conversations")).json()) as any).conversations as any[]).filter((c) => c.kind === "owner-dm");
  it("each owner has their own DM with each agent and never sees the other's: list, read, post, search and the stream", async () => {
    const w = await world();
    const c = await coOwner(w, "ivy@example.com");
    const e = await enrol(c.held);
    const first = await dmsOf(w.owner), mine = await dmsOf(e.passed);
    expect(first.length).toBeGreaterThan(0);
    expect(mine.map((x) => x.id).sort()).toEqual(first.map((x) => `${x.id}-${c.id}`).sort());
    expect(first.some((x) => x.id.endsWith(`-${c.id}`))).toBe(false); // the first owner doesn't see theirs
    const ownDm = first[0]!.id, coDm = `${ownDm}-${c.id}`;
    expect((await local(e.passed, "GET", `/api/conversations/${ownDm}`)).status).toBe(404);
    expect((await local(e.passed, "GET", `/api/conversations/${ownDm}/messages`)).status).toBe(404);
    expect((await local(e.passed, "POST", `/api/conversations/${ownDm}/messages`, { text: "hi", clientMessageId: "m1" })).status).toBe(404);
    expect((await local(w.owner, "GET", `/api/conversations/${coDm}`)).status).toBe(404);
    expect((await local(w.owner, "POST", `/api/conversations/${coDm}/messages`, { text: "hi", clientMessageId: "m2" })).status).toBe(404);
    // The co-owner talks to the agent in their own DM and the answer lands there, not in the first owner's.
    const sent = await local(e.passed, "POST", `/api/conversations/${coDm}/messages`, { text: "hello from the co-owner", clientMessageId: "m3" });
    expect(sent.status).toBe(201);
    let msgs: any[] = [];
    for (let i = 0; i < 100 && msgs.filter((m) => m.senderRole === "agent").length === 0; i++) { await new Promise((r) => setTimeout(r, 50)); msgs = ((await (await local(e.passed, "GET", `/api/conversations/${coDm}/messages`)).json()) as any).messages; }
    expect(msgs.some((m) => m.senderRole === "agent")).toBe(true);
    expect(msgs.find((m) => m.text === "hello from the co-owner")?.senderName).toMatch(/ \(owner\)$/); // a co-owner's lines say who wrote them
    const coPost = msgs.find((m) => m.text === "hello from the co-owner");
    expect(coPost.senderId).not.toBe("owner"); // D115: a co-owner's post carries their own id, so no check meant for the first owner trusts it
    expect(coPost.senderId).toBe(c.id);
    expect(JSON.stringify(coPost)).not.toContain("ivy@example.com"); // and never their email
    expect(coPost.senderName).toMatch(/^ivy \(owner\)$/);
    const firstMsgs = ((await (await local(w.owner, "GET", `/api/conversations/${ownDm}/messages`)).json()) as any).messages as any[];
    expect(JSON.stringify(firstMsgs)).not.toContain("hello from the co-owner");
    const found = ((await (await local(w.owner, "GET", "/api/search?q=hello%20from%20the%20co-owner")).json()) as any).results as any[];
    expect(found).toHaveLength(0); // search hides it too
    // The agent view a co-owner reads names their DM.
    const agents = ((await (await local(e.passed, "GET", "/api/agents")).json()) as any).agents as any[];
    expect(agents.every((a) => a.dmId.endsWith(`-${c.id}`))).toBe(true);
  });
});

describe("D115 the router writes owner notices to every owner", () => {
  const dmOf = (c: { id: string }, agent: string) => `dm-${agent}-${c.id}`;
  it("an owner notice about an agent (its daily limit reached) lands in every owner's DM with it, once each", async () => {
    const w = await world();
    const c = await coOwner(w, "kay@example.com");
    const e = await enrol(c.held);
    await local(e.passed, "GET", "/api/conversations");
    const coDm = dmOf(c, "echo");
    expect((await local(w.owner, "PUT", "/api/agents/echo/limits", { dailyTokens: 1000 })).status).toBe(200);
    for (let i = 0; i < 6; i++) { await local(w.owner, "POST", "/api/conversations/dm-echo/messages", { text: `burn ${i} ${"x".repeat(200)}`, clientMessageId: `b${i}` }); await srv!.idle(); }
    await local(w.owner, "POST", "/api/conversations/dm-echo/messages", { text: "over the limit", clientMessageId: "b-over" });
    await srv!.idle();
    const sys = async (who: Who, cid: string) => (((await (await local(who, "GET", `/api/conversations/${cid}/messages`)).json()) as any).messages as any[]).filter((m) => m.senderRole === "system" && /daily token limit/.test(m.text));
    expect(await sys(w.owner, "dm-echo")).toHaveLength(1);
    expect(await sys(e.passed, coDm)).toHaveLength(1);
  });
});

describe("D115 owner names", () => {
  const postedName = async (w: W, who: Who, text: string) => {
    const dm = (((await (await local(who, "GET", "/api/conversations")).json()) as any).conversations as any[]).find((c) => c.kind === "owner-dm");
    expect((await local(who, "POST", `/api/conversations/${dm.id}/messages`, { text, clientMessageId: `n-${text.replace(/ /g, "-")}` })).status).toBe(201);
    const msgs = ((await (await local(who, "GET", `/api/conversations/${dm.id}/messages`)).json()) as any).messages as any[];
    return msgs.find((m) => m.text === text);
  };
  it("two owners with the same name are told apart, and a reserved name is not taken", async () => {
    const w = await world();
    const a = await coOwner(w, "sam@one.example.com"), b = await coOwner(w, "sam@two.example.com");
    const ma = await postedName(w, (await enrol(a.held)).passed, "from a"), mb = await postedName(w, (await enrol(b.held)).passed, "from b");
    expect([ma.senderName, mb.senderName].sort()).toEqual(["sam #2 (owner)", "sam (owner)"]); // which is "#2" follows who joined first
    expect(ma.senderId).not.toBe(mb.senderId);
    const r = await coOwner(w, "user@three.example.com");
    const mr = await postedName(w, (await enrol(r.held)).passed, "from r");
    expect(mr.senderName).not.toMatch(/^user \(owner\)$/); // "user" would pass for the platform's own speaker tag
  });
});

describe("D115 old owner posts", () => {
  it("a post stored as \"Owner\" reads back with the first owner's current name: list, thread and stream", async () => {
    const w = await world();
    const dm = ((await (await local(w.owner, "GET", "/api/conversations")).json() as any).conversations as any[]).find((c) => c.kind === "owner-dm");
    expect((await local(w.owner, "POST", `/api/conversations/${dm.id}/messages`, { text: "an old post", clientMessageId: "old1" })).status).toBe(201);
    const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
    const raw = new DatabaseSync(join(dir, "orcie.db"));
    raw.prepare("UPDATE messages SET sender_name='Owner' WHERE text='an old post'").run();
    raw.prepare("UPDATE people SET display_name='Boss Lee' WHERE id='owner'").run(); // the owner gets their name after the post was stored
    raw.close();
    const msgs = ((await (await local(w.owner, "GET", `/api/conversations/${dm.id}/messages`)).json()) as any).messages as any[];
    const old = msgs.find((m) => m.text === "an old post");
    expect(old.senderName).not.toBe("Owner");
    expect(old.senderName).toBe("Boss Lee (owner)");
    // The stream replays the event as it was stored; the viewer still names it.
    const ctl = new AbortController();
    const res = await fetch(`${srv!.url}/api/events`, { headers: { cookie: w.owner.cookie, "last-event-id": "0" }, signal: ctl.signal });
    const reader = res.body!.getReader();
    let seen = "";
    for (let i = 0; i < 40 && !seen.includes("an old post"); i++) { const r = await Promise.race([reader.read(), new Promise<{ done: true; value: undefined }>((ok) => setTimeout(() => ok({ done: true, value: undefined }), 500))]); if (r.done) break; seen += new TextDecoder().decode(r.value); }
    ctl.abort();
    const frame = seen.split("\n\n").find((f) => f.includes("an old post")) ?? "";
    expect(frame).toContain("Boss Lee (owner)");
    expect(frame).not.toContain('"senderName":"Owner"');
  });
});
