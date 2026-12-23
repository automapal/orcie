import { createHash } from "node:crypto";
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
  srv = await startServer({ port: 0, dataDir: dir, serverKeyPath: join(keyDir, "automapal-orcie", "server.key"), publicHost: HOST, publicPort: 0, googleIdp: idp, ownerEmail: "Boss@Example.com", ...(passwordSecondFactor ? { passwordSecondFactor: true } : {}), clock: { now: () => new Date(nowMs) }, sessionIdleMs: 400 * DAY, sessionMaxMs: 400 * DAY });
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

const memberVia = async (w: W, email: string, grants: Record<string, unknown>) => {
  const made = await mkLink(w, { letInWithoutAsking: true, role: "member", canSend: true, ...grants });
  expect(made.status).toBe(201);
  const j = await localPost(`/api/join/${tokenOf(((await made.json()) as any).url)}/password`, { email, password: PW });
  expect(j.status).toBe(201);
  const who = await whoOf(sidOfRes(j));
  return { who, id: ((await w.people()).find((p) => p.email === email) as any).id as string };
};
const dmsOf = async (who: Who) => (((await (await local(who, "GET", "/api/conversations")).json()) as any).conversations as any[]).filter((c) => c.kind === "member-dm");

describe("D116 members DM the agents the owner shares", () => {
  it("a member gets a DM with each granted agent and none with any other; HR cannot be granted", async () => {
    const w = await world();
    const a = await memberVia(w, "kim@example.com", { agents: ["echo"] });
    const mine = await dmsOf(a.who);
    expect(mine).toHaveLength(1);
    expect(mine[0].id).toBe(`dm-echo-m-${createHash("sha256").update(a.id).digest("hex").slice(0, 12)}`);
    expect((await local(a.who, "GET", "/api/conversations/dm-echo")).status).toBe(404); // the owner's DM is not theirs
    expect((await local(a.who, "GET", "/api/conversations/dm-hr")).status).toBe(404);
    const hr = await mkLink(w, { role: "member", agents: ["hr"] });
    expect(hr.status).toBe(400);
    expect(((await hr.json()) as any).code).toBe("bad_grants");
  });

  it("only that member and the owners can read it; another member gets 404 on read and post", async () => {
    const w = await world();
    const a = await memberVia(w, "kim@example.com", { agents: ["echo"] });
    const b = await memberVia(w, "lee@example.com", { agents: ["echo"] });
    const dmA = (await dmsOf(a.who))[0].id, dmB = (await dmsOf(b.who))[0].id;
    expect(dmA).not.toBe(dmB);
    expect((await local(a.who, "POST", `/api/conversations/${dmA}/messages`, { text: "hello from kim", clientMessageId: "k1" })).status).toBe(201);
    expect((await local(b.who, "GET", `/api/conversations/${dmA}/messages`)).status).toBe(404);
    expect((await local(b.who, "POST", `/api/conversations/${dmA}/messages`, { text: "x", clientMessageId: "b1" })).status).toBe(404);
    const owner = ((await (await local(w.owner, "GET", `/api/conversations/${dmA}/messages`)).json()) as any).messages as any[];
    expect(owner.some((m) => m.text === "hello from kim")).toBe(true); // every owner can read a member's DM
    const search = ((await (await local(b.who, "GET", "/api/search?q=hello%20from%20kim")).json()) as any).results as any[];
    expect(search).toHaveLength(0);
  });

  it("owners see whose chat a member DM is, by cleaned name and nothing else; a member's own view has no member field", async () => {
    const w = await world();
    const a = await memberVia(w, "kim@example.com", { agents: ["echo"] });
    // The DM exists as soon as the grant does: the owners see it before the member has loaded anything.
    const seen = (((await (await local(w.owner, "GET", "/api/conversations")).json()) as any).conversations as any[]).find((c) => c.kind === "member-dm");
    expect(seen.member).toEqual({ name: "kim" });
    expect(JSON.stringify(seen)).not.toContain("example.com");
    expect((await dmsOf(a.who))[0].member).toBeUndefined();
  });

  it("a member who cannot send reads their granted DM but cannot post in it", async () => {
    const w = await world();
    const a = await memberVia(w, "kim@example.com", { agents: ["echo"], canSend: false });
    const dm = (await dmsOf(a.who))[0].id;
    expect((await local(a.who, "GET", `/api/conversations/${dm}/messages`)).status).toBe(200);
    const post = await local(a.who, "POST", `/api/conversations/${dm}/messages`, { text: "hello", clientMessageId: "c1" });
    expect(post.status).toBe(403);
  });

  it("revoking the grant hides the DM at once, keeps its history for the owner and writes audit rows", async () => {
    const w = await world();
    const a = await memberVia(w, "kim@example.com", { agents: ["echo"] });
    const dm = (await dmsOf(a.who))[0].id;
    expect((await local(a.who, "POST", `/api/conversations/${dm}/messages`, { text: "before revoke", clientMessageId: "k1" })).status).toBe(201);
    const rv = await local(w.owner, "PUT", `/api/people/${a.id}/access`, { role: "member", canSend: true, rooms: [], agents: [] });
    expect(rv.status).toBe(200);
    expect((await local(a.who, "GET", `/api/conversations/${dm}/messages`)).status).toBe(404);
    expect((await local(a.who, "POST", `/api/conversations/${dm}/messages`, { text: "after", clientMessageId: "k2" })).status).toBe(404);
    expect((await dmsOf(a.who))).toHaveLength(0);
    const kept = ((await (await local(w.owner, "GET", `/api/conversations/${dm}/messages`)).json()) as any).messages as any[];
    expect(kept.some((m) => m.text === "before revoke")).toBe(true);
    const kinds = (await auditKinds(w)).map((x) => x.kind);
    expect(kinds).toEqual(expect.arrayContaining(["member_dm.granted", "member_dm.revoked"]));
  });

  it("disabling the member or laying off the agent ends the grant with an audit row", async () => {
    const w = await world();
    const a = await memberVia(w, "kim@example.com", { agents: ["echo"] });
    const b = await memberVia(w, "lee@example.com", { agents: ["echo"] });
    expect((await local(w.owner, "PATCH", `/api/people/${a.id}`, { state: "disabled" })).status).toBe(200);
    const grantsOf = async (id: string) => ((await (await local(w.owner, "GET", "/api/people")).json()) as any).people.find((p: any) => p.id === id)?.grants?.agents;
    expect(await grantsOf(a.id)).toEqual([]);
    expect((await auditKinds(w)).filter((x) => x.kind === "member_dm.revoked").length).toBe(1);
    expect((await local(w.owner, "POST", "/api/agents/echo/layoff", { confirm: "echo" })).status).toBe(200);
    expect(await grantsOf(b.id)).toEqual([]);
    expect((await dmsOf(b.who))).toHaveLength(0);
  });
});

describe("D116 the daily limit of turns", () => {
  it("stops the turn past the cap, keeps the post, tells the member and each owner once, and counts across the member's DMs", async () => {
    const w = await world();
    const a = await memberVia(w, "kim@example.com", { agents: ["echo"] });
    expect((await local(w.owner, "PUT", `/api/people/${a.id}/dm-cap`, { perDay: 2 })).status).toBe(200);
    const dm = (await dmsOf(a.who))[0].id;
    const post = async (text: string) => { const r = await local(a.who, "POST", `/api/conversations/${dm}/messages`, { text, clientMessageId: `c-${text.replace(/ /g, "-")}` }); await srv!.idle(); return r; };
    expect((await (await post("turn one")).json() as any).limitReached).toBeUndefined();
    expect((await (await post("turn two")).json() as any).limitReached).toBeUndefined();
    const third = await post("turn three");
    expect(third.status).toBe(201);
    expect(((await third.json()) as any).limitReached).toBe(true);
    await post("turn four");
    const mine = ((await (await local(a.who, "GET", `/api/conversations/${dm}/messages`)).json()) as any).messages as any[];
    expect(mine.filter((m) => m.senderRole === "agent")).toHaveLength(2); // two turns ran, the third and fourth posts started none
    expect(mine.some((m) => m.text === "turn three")).toBe(true); // the post is stored
    expect(mine.filter((m) => m.text === "The limit for today is reached")).toHaveLength(1);
    const ownerDm = ((await (await local(w.owner, "GET", "/api/conversations/dm-echo/messages")).json()) as any).messages as any[];
    expect(ownerDm.filter((m) => /reached today's limit of 2 turns/.test(m.text))).toHaveLength(1); // one notice per member per day
  });
  it("only an owner sets it, within 1 to 1000, and the default is 50", async () => {
    const w = await world();
    const a = await memberVia(w, "kim@example.com", { agents: ["echo"] });
    for (const body of [{ perDay: 0 }, { perDay: 1001 }, { perDay: 1.5 }, { perDay: "9" }, {}, { perDay: 5, x: 1 }]) expect((await local(w.owner, "PUT", `/api/people/${a.id}/dm-cap`, body)).status, JSON.stringify(body)).toBe(400);
    expect((await local(a.who, "PUT", `/api/people/${a.id}/dm-cap`, { perDay: 999 })).status).toBeGreaterThanOrEqual(400);
    expect(((await (await local(w.owner, "PUT", `/api/people/${a.id}/dm-cap`, { perDay: null })).json()) as any).perDay).toBe(50);
  });
});

describe("D116 what the screens need", () => {
  it("People rows carry each member's daily cap, and a member's DM says how many owners can read it", async () => {
    const w = await world();
    const a = await memberVia(w, "kim@example.com", { agents: ["echo"] });
    const row = async () => (((await (await local(w.owner, "GET", "/api/people")).json()) as any).people as any[]).find((p) => p.id === a.id);
    expect((await row()).dmCap).toBe(50);
    await local(w.owner, "PUT", `/api/people/${a.id}/dm-cap`, { perDay: 7 });
    expect((await row()).dmCap).toBe(7);
    expect((await dmsOf(a.who))[0].owners).toBe(1);
    const made = await local(w.owner, "POST", "/api/invite-links", { role: "owner" });
    await localPost(`/api/join/${tokenOf(((await made.json()) as any).url)}/password`, { email: "max@example.com", password: PW });
    expect((await dmsOf(a.who))[0].owners).toBe(2);
    expect(JSON.stringify((await dmsOf(a.who))[0])).not.toContain("max@");
  });
});
