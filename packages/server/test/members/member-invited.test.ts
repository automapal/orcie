// D78 part (c): a verified invited email is approved at once with the invite's grants. (Header kept from member-pending.) A stranger who signs in with Google on the public address becomes a pending request with no grants;
// the owner approves (grants default to nothing) or denies (blocked 7 days); limits keep the list small.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createFakeIdp, type IdentityProvider } from "../../src/adapters/google-idp.js";
import { openSqlitePeople } from "../../src/adapters/sqlite-people.js";
import { openSqliteInvites } from "../../src/adapters/sqlite-invites.js";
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
async function world() {
  nowMs = Date.now();
  const fake = createFakeIdp({ now: () => new Date(nowMs) });
  const asked = new Map<string, { clientId: string; redirectUri: string; nonce: string; codeChallenge: string }>();
  const idp: IdentityProvider = { ...fake, authorizeUrl: (p) => { asked.set(p.state, p); return fake.authorizeUrl(p); } };
  const c = openFileCredentials(dir, "default");
  c.put("signin", "google-client-id", "123-abc.apps.googleusercontent.com"); c.put("signin", "google-client-secret", "GOCSPX-secretvalue");
  srv = await startServer({ port: 0, dataDir: dir, serverKeyPath: join(keyDir, "automapal-orcie", "server.key"), publicHost: HOST, publicPort: 0, googleIdp: idp, clock: { now: () => new Date(nowMs) }, sessionIdleMs: 400 * DAY, sessionMaxMs: 400 * DAY });
  const signIn = async (sub: string, email: string, ip = "192.0.2.10", verified = true) => {
    const st = await pub("GET", "/api/auth/google/start", [["CF-Connecting-IP", ip]]);
    const pre = String([st.headers["set-cookie"]].flat().find((x) => String(x).startsWith("__Host-orcie_pre=")) ?? "").split(";")[0]!;
    const state = new URL(String(st.headers["location"]), ORIGIN).searchParams.get("state")!;
    const a = asked.get(state)!;
    const code = fake.issue({ clientId: a.clientId, redirectUri: a.redirectUri, challenge: a.codeChallenge, nonce: a.nonce, sub, email, verified });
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


const invite = (email: string, grants: Partial<{ role: "member" | "viewer"; canSend: boolean; rooms: string[]; agents: string[] }> = {}) => {
  const st = openSqliteInvites(dir, "default");
  const r = st.create(email, { role: "viewer", canSend: false, rooms: [], agents: [], ...grants }, new Date(nowMs));
  st.close();
  return r!;
};
const status = async (cookie: string) => (await sessionOf(cookie));

describe("an invited email (D78 part c)", () => {
  it("accepting an invite that holds a trusted room ends the owner's trust of it, audited; other rooms stay trusted (Trust, request #87)", async () => {
    const w = await world();
    const mk = async (title: string) => (await (await local(w.owner, "POST", "/api/rooms", { title, agentIds: ["echo"] })).json() as any).id as string;
    const [a, b] = [await mk("Open"), await mk("Closed")];
    for (const r of [a, b]) expect((await local(w.owner, "PUT", `/api/rooms/${r}/trust`, {})).status).toBe(200);
    invite("ivy@example.com", { role: "member", canSend: true, rooms: [a], agents: ["echo"] });
    expect((await w.signIn("sub-ivy", "ivy@example.com")).headers["location"]).toBe("/");
    const view = async (r: string) => (await (await local(w.owner, "GET", `/api/conversations/${r}`)).json() as any).trusted;
    expect(await view(a)).toBeFalsy();
    expect(await view(b)).toBe(true);
    const ended = ((await (await local(w.owner, "GET", "/api/audit")).json() as any).entries as any[]).filter((e) => e.kind === "room.trust_cleared").map((e) => e.detail);
    expect(ended).toEqual([`${a}: invite_accepted`]);
  });
  it("is approved at once with exactly the invite's grants, signs in with Google alone and is not a pending request", async () => {
    const w = await world();
    const room = (await (await local(w.owner, "POST", "/api/rooms", { title: "Open", agentIds: ["echo"] })).json() as any).id as string;
    invite("Ivy@Example.com", { role: "member", canSend: true, rooms: [room], agents: ["echo"] });
    const r = await w.signIn("sub-ivy", "ivy@example.com");
    expect(r.headers["location"]).toBe("/");
    const me = await status(cookieOf(r));
    expect(me.status).toBe("approved");
    expect([me.secondFactorRequired, me.secondFactorPassed]).toEqual([false, true]);
    const row = (await w.people()).find((p) => p.email === "ivy@example.com");
    expect([row.state, row.role, row.canSend, row.grants]).toEqual(["approved", "member", true, { rooms: [room], agents: ["echo"] }]);
    expect((await w.requests()).requests).toHaveLength(0);
    const kinds = ((await (await local(w.owner, "GET", "/api/audit")).json() as any).entries as any[]).map((e) => e.kind);
    expect(kinds).toContain("invite.used");
    expect(JSON.stringify(kinds)).not.toContain("ivy");
  });

  it("an invitee with can-send posts in the granted room on the public address (201); a viewer gets 403, another room 404", async () => {
    const w = await world();
    const room = (await (await local(w.owner, "POST", "/api/rooms", { title: "Open", agentIds: ["echo"] })).json() as any).id as string;
    const other = (await (await local(w.owner, "POST", "/api/rooms", { title: "Closed", agentIds: ["echo"] })).json() as any).id as string;
    invite("ivy@example.com", { role: "member", canSend: true, rooms: [room], agents: ["echo"] });
    invite("vic@example.com", { role: "viewer", rooms: [room], agents: ["echo"] });
    const send = async (email: string, sub: string, where: string, id: string) => {
      const cookie = cookieOf(await w.signIn(sub, email));
      const csrf = (await sessionOf(cookie)).csrfToken as string;
      return pub("POST", `/api/conversations/${where}/messages`, [["Cookie", cookie], ["Origin", ORIGIN], ["x-csrf-token", csrf], ["content-type", "application/json"]], JSON.stringify({ text: "hi", clientMessageId: id }));
    };
    expect((await send("ivy@example.com", "sub-ivy", room, "m1")).status).toBe(201);
    expect((await send("ivy@example.com", "sub-ivy", other, "m2")).status).toBe(404);
    expect((await send("vic@example.com", "sub-vic", room, "m3")).status).toBe(403);
  });

  it("an unverified email gets nothing and leaves the invite open", async () => {
    const w = await world();
    invite("una@example.com", { role: "member", canSend: true });
    const r = await w.signIn("sub-una", "una@example.com", "192.0.2.10", false);
    expect(cookieOf(r)).toBe("");
    expect((await w.people()).find((p) => p.email === "una@example.com")).toBeUndefined();
    const st = openSqliteInvites(dir, "default");
    expect(st.list(new Date(nowMs))[0]!.status).toBe("open");
    st.close();
  });

  it("is single use: a second Google account with the same email becomes an ordinary pending request", async () => {
    const w = await world();
    invite("dup@example.com", { role: "member", canSend: true });
    await w.signIn("sub-first", "dup@example.com", "198.51.100.1");
    const second = await w.signIn("sub-second", "dup@example.com", "198.51.100.2");
    expect((await status(cookieOf(second))).status).toBe("pending");
    const rows = (await w.people()).filter((p) => p.email === "dup@example.com");
    expect(rows.map((p) => p.state).sort()).toEqual(["approved", "pending"]);
    expect(rows.find((p) => p.state === "pending").canSend).toBe(false);
  });

  it("an expired invite gives nothing", async () => {
    const w = await world();
    invite("old@example.com", { role: "member", canSend: true });
    nowMs += 14 * DAY;
    const r = await w.signIn("sub-old", "old@example.com");
    expect((await status(cookieOf(r))).status).toBe("pending");
  });

  it("works while 20 requests are waiting and from an address that used up its sign-ups", async () => {
    const w = await world();
    for (let i = 0; i < 20; i++) expect((await w.signIn(`sub-${i}`, `p${i}@example.com`, `198.51.100.${i + 1}`)).headers["location"]).toBe("/");
    expect((await w.signIn("sub-late", "late@example.com", "203.0.113.5")).headers["location"]).toBe("/?signin=requests_full");
    invite("vip@example.com", { role: "member", canSend: false });
    const r = await w.signIn("sub-vip", "vip@example.com", "203.0.113.5");
    expect(r.headers["location"]).toBe("/");
    expect((await status(cookieOf(r))).status).toBe("approved");
    expect((await w.requests()).requests).toHaveLength(20);
  });

  it("an existing person signing in again is not touched by an invite for their email", async () => {
    const w = await world();
    await w.signIn("sub-eve", "eve@example.com");
    invite("eve@example.com", { role: "member", canSend: true });
    const again = await w.signIn("sub-eve", "eve@example.com");
    expect((await status(cookieOf(again))).status).toBe("pending");
    const st = openSqliteInvites(dir, "default");
    expect(st.list(new Date(nowMs))[0]!.status).toBe("open");
    st.close();
  });
});
