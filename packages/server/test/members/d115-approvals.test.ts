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

describe("D115 an approval or a question goes to every owner and the first answer wins", () => {
  it("two owners answering one decision: one 200, the other 409 already_answered with the request shown as answered; the answer lands once, in the request's DM", async () => {
    const w = await world();
    const c = await coOwner(w, "max@example.com");
    const e = await enrol(c.held);
    await local(e.passed, "GET", "/api/conversations");
    await ctl("POST", "/api/test/script", { replies: [{ text: "asking", tools: [{ name: "ask_owner", args: { kind: "decision", title: "Which colour?", options: ["Red", "Blue"], urgency: "high" } }] }] });
    expect((await local(w.owner, "POST", "/api/conversations/dm-echo/messages", { text: "ask me", clientMessageId: "q1" })).status).toBe(201);
    await srv!.idle();
    const listFor = async (who: Who) => ((await (await local(who, "GET", "/api/requests")).json()) as any).requests as any[];
    const [mineFirst] = await listFor(w.owner), [mineCo] = await listFor(e.passed);
    expect(mineFirst?.title).toBe("Which colour?");
    expect(mineCo?.id).toBe(mineFirst.id); // both owners are asked
    const answer = (who: Who, option: number) => local(who, "POST", `/api/requests/${mineFirst.id}/answer`, { option });
    const [a, b] = await Promise.all([answer(w.owner, 0), answer(e.passed, 1)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const loser = a.status === 409 ? a : b;
    const lost = (await loser.json()) as any;
    expect(lost.error).toBe("already_answered");
    expect(lost.request?.state).toBe("answered"); // the other owner's screen can show it as answered
    expect((await listFor(w.owner)).find((r) => r.id === mineFirst.id)?.state ?? "answered").toBe("answered");
    await srv!.idle();
    const dm = ((await (await local(w.owner, "GET", "/api/conversations/dm-echo/messages")).json()) as any).messages as any[];
    expect(dm.filter((m) => m.senderRole === "owner" && /Which colour|answer/i.test(m.text) && m.text !== "ask me")).toHaveLength(1); // one answer, not two
  });

  it("a co-owner's answer is stored with their own id and their name, not \"owner\"", async () => {
    const w = await world();
    const c = await coOwner(w, "max@example.com");
    const e = await enrol(c.held);
    await local(e.passed, "GET", "/api/conversations");
    await ctl("POST", "/api/test/script", { replies: [{ text: "asking", tools: [{ name: "ask_owner", args: { kind: "decision", title: "Which colour?", options: ["Red", "Blue"], urgency: "high" } }] }] });
    expect((await local(w.owner, "POST", "/api/conversations/dm-echo/messages", { text: "ask me", clientMessageId: "q1" })).status).toBe(201);
    await srv!.idle();
    const [req] = ((await (await local(e.passed, "GET", "/api/requests")).json()) as any).requests as any[];
    expect((await local(e.passed, "POST", `/api/requests/${req.id}/answer`, { option: 1 })).status).toBe(200);
    await srv!.idle();
    const dm = ((await (await local(w.owner, "GET", "/api/conversations/dm-echo/messages")).json()) as any).messages as any[];
    const ans = dm.find((m) => m.senderRole === "owner" && m.text !== "ask me");
    expect(ans.senderId).toBe(c.id);
    expect(ans.senderName).toBe("max (owner)");
  });
});
