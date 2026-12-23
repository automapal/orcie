// D115: two owners and one request. The first answer decides it; the other owner then sees it answered and cannot answer again.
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
async function world(localOnly = false) {
  nowMs = Date.now();
  const fake = createFakeIdp({ now: () => new Date(nowMs) });
  const asked = new Map<string, { clientId: string; redirectUri: string; nonce: string; codeChallenge: string }>();
  const idp: IdentityProvider = { ...fake, authorizeUrl: (p) => { asked.set(p.state, p); return fake.authorizeUrl(p); } };
  const c = openFileCredentials(dir, "default");
  c.put("signin", "google-client-id", "123-abc.apps.googleusercontent.com"); c.put("signin", "google-client-secret", "GOCSPX-secretvalue");
  srv = await startServer({ port: 0, dataDir: dir, serverKeyPath: join(keyDir, "automapal-orcie", "server.key"), googleIdp: idp, ownerEmail: "Boss@Example.com", testLogin: true, clock: { now: () => new Date(nowMs) }, sessionIdleMs: 400 * DAY, sessionMaxMs: 400 * DAY });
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


const ctlJson = async (m: string, p: string, b?: unknown) => (await ctl(m, p, b)).json() as Promise<any>;


const memberVia = async (owner: Who, email: string, grants: Record<string, unknown>) => {
  const made = await local(owner, "POST", "/api/invite-links", { letInWithoutAsking: true, role: "member", canSend: true, ...grants });
  expect(made.status).toBe(201);
  const j = await localPost(`/api/join/${tokenOf(((await made.json()) as any).url)}/password`, { email, password: PW });
  expect(j.status).toBe(201);
  return await whoOf(sidOfRes(j));
};
const turnsWith = async (needle: string) => (((await (await ctl("GET", "/api/test/turns")).json()) as any).turns as any[]).filter((x) => String(x.prompt).includes(needle));
async function setup() {
  const w = await world();
  const e = await enrol(w.owner);
  const room = ((await (await local(e.passed, "POST", "/api/rooms", { title: "Plans", agentIds: ["echo"] })).json()) as any).id as string;
  const say = async (cid: string, text: string, id: string) => {
    await ctl("POST", "/api/test/script", { replies: [{ text: "ok" }] });
    expect((await local(e.passed, "POST", `/api/conversations/${cid}/messages`, { text, clientMessageId: id })).status).toBe(201);
    await srv!.idle();
    return (await turnsWith(text)).pop();
  };
  const mode = (cid: string, m: string, who: Who = e.passed) => local(who, "PUT", `/api/conversations/${cid}/relaxed`, { mode: m });
  const sw = (on: boolean) => local(e.passed, "PUT", "/api/safety/relaxed", { on });
  return { w, e, room, say, mode, sw };
}

describe("D108 relaxed mode per conversation", () => {
  it("needs two-step sign-in set up and passed to make a chat relaxed", async () => {
    const w = await world(); // the first owner has not set up a second step
    const room = ((await (await local(w.owner, "POST", "/api/rooms", { title: "Plans", agentIds: ["echo"] })).json()) as any).id as string;
    const r = await local(w.owner, "PUT", `/api/conversations/${room}/relaxed`, { mode: "on" });
    expect(r.status).toBe(403);
    expect(((await r.json()) as any).code).toBe("2fa_setup_required");
    expect((await local(w.owner, "PUT", `/api/conversations/${room}/relaxed`, { mode: "off" })).status).toBe(200); // guarding more needs no proof
  });
  it("default follows the whole-Orcie switch both ways", async () => {
    const { room, say, sw } = await setup();
    expect((await say(room, "first words", "r1")).relaxed).not.toBe(true);
    expect((await sw(true)).status).toBe(200);
    expect((await say(room, "second words", "r2")).relaxed).toBe(true);
    expect((await sw(false)).status).toBe(200);
    expect((await say(room, "third words", "r3")).relaxed).not.toBe(true);
  });
  it("the switch is the master: with it off nothing is relaxed whatever a chat says; with it on, a chat set off stays guarded", async () => {
    const { e, room, say, mode, sw } = await setup();
    expect((await mode(room, "on")).status).toBe(200);
    expect((await say(room, "switch off words", "r1")).relaxed).not.toBe(true); // "on" is kept but inactive
    const view = ((await (await local(e.passed, "GET", `/api/conversations/${room}`)).json()) as any).relaxed;
    expect(view).toEqual({ mode: "on", effective: false, inactive: true });
    expect((await sw(true)).status).toBe(200);
    expect((await say(room, "switch on words", "r2")).relaxed).toBe(true); // the kept setting is live again
    expect((await mode(room, "off")).status).toBe(200);
    expect((await say(room, "guarded room", "r3")).relaxed).not.toBe(true); // set off, switch on: guarded
    expect((await say("dm-echo", "relaxed dm", "d2")).relaxed).toBe(true); // other chats follow the switch
  });
  it("a relay from a relaxed room starts a guarded turn in a target set off, and the reverse", async () => {
    const { e, room, say, mode, sw } = await setup();
    const other = ((await (await local(e.passed, "POST", "/api/agents", { name: "Quill", providerId: "fake", model: "fake-1" })).json()) as any);
    expect(other.id, JSON.stringify(other)).toBeDefined();
    const target = ((await (await local(e.passed, "POST", "/api/rooms", { title: "Target", agentIds: ["echo", other.id] })).json()) as any).id as string;
    expect((await sw(true)).status).toBe(200);
    expect((await mode(target, "off")).status).toBe(200); // the target is guarded, the sender's room follows the switch (relaxed)
    const sc = await ctl("POST", "/api/test/script", { replies: [{ text: "relaying", tools: [{ name: "send_message", args: { conversationId: target, text: "@Quill relayed words" } }] }, "got it"] }); expect(sc.status).toBe(200);
    expect((await local(e.passed, "POST", `/api/conversations/${room}/messages`, { text: "please relay", clientMessageId: "x1" })).status).toBe(201);
    await srv!.idle();
    const sender = (await turnsWith("please relay"))[0]; // the first turn is the sender's; a later one is the target room's
    expect(sender.relaxed).toBe(true); // the sender's turn is relaxed
    const relayed = (await turnsWith("relayed words"))[0];
    expect(relayed, "the relay started a turn in the target").toBeDefined();
    expect(relayed.relaxed).not.toBe(true); // and the target's turn uses the target's value, not the sender's
    void say;
  });
  it("shows mode and effective value in the owner's view, and audits every change with the old and new value", async () => {
    const { w, e, room, mode } = await setup();
    const v = ((await (await mode(room, "on")).json()) as any);
    expect(v.relaxed).toEqual({ mode: "on", effective: false, inactive: true });
    const list = (((await (await local(e.passed, "GET", "/api/conversations")).json()) as any).conversations as any[]).find((c) => c.id === room);
    expect(list.relaxed).toEqual({ mode: "on", effective: false, inactive: true });
    await mode(room, "off");
    const audits = ((await (await local(e.passed, "GET", "/api/audit")).json()) as any).entries as any[];
    const rows = audits.filter((x) => x.kind === "conversation.relaxed_changed").map((x) => x.detail);
    expect(rows.some((d: string) => d.includes(room) && d.includes("default -> on"))).toBe(true);
    expect(rows.some((d: string) => d.includes(room) && d.includes("on -> off"))).toBe(true);
    void w;
  });
  it("needs a passed two-step sign-in to relax, a co-owner with their own second step may too, a bad body 400", async () => {
    const { w, e, room, mode } = await setup();
    const made = await local(e.passed, "POST", "/api/invite-links", { role: "owner" });
    const j = await localPost(`/api/join/${tokenOf(((await made.json()) as any).url)}/password`, { email: "max@example.com", password: PW });
    expect(j.status).toBe(201);
    const ce = await enrol(await whoOf(sidOfRes(j)));
    const r = await mode(room, "on", ce.passed);
    expect(r.status).toBe(200); // a co-owner has the owner's permissions; their own passed second step is what counts
    expect((await local(e.passed, "PUT", `/api/conversations/${room}/relaxed`, { mode: "sometimes" })).status).toBe(400);
    expect((await local(e.passed, "PUT", `/api/conversations/${room}/relaxed`, { mode: "on", extra: 1 })).status).toBe(400);
    expect((await mode("nope", "on")).status).toBe(404);
    expect((await mode(room, "off")).status).toBe(200); // turning it off needs no second step proof beyond the session
  });
  it("a member's DM can't be set and is never relaxed, even with the switch on", async () => {
    const { e, mode, sw } = await setup();
    const m = await memberVia(e.passed, "kim@example.com", { agents: ["echo"] });
    const dm = (((await (await local(m, "GET", "/api/conversations")).json()) as any).conversations as any[]).find((c) => c.kind === "member-dm").id as string;
    const r = await mode(dm, "on");
    expect(r.status).toBe(400);
    expect(((await r.json()) as any).code).toBe("not_allowed");
    expect((await sw(true)).status).toBe(200);
    await ctl("POST", "/api/test/script", { replies: [{ text: "ok" }] });
    expect((await local(m, "POST", `/api/conversations/${dm}/messages`, { text: "member words", clientMessageId: "m1" })).status).toBe(201);
    await srv!.idle();
    expect((await turnsWith("member words")).pop().relaxed).not.toBe(true);
  });
});
