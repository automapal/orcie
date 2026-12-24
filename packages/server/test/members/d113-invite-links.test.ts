// D113: invite links. A link is applied after Google sign-in, on the server, in one statement with its use count.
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
async function world() {
  nowMs = Date.now();
  const fake = createFakeIdp({ now: () => new Date(nowMs) });
  const asked = new Map<string, { clientId: string; redirectUri: string; nonce: string; codeChallenge: string }>();
  const idp: IdentityProvider = { ...fake, authorizeUrl: (p) => { asked.set(p.state, p); return fake.authorizeUrl(p); } };
  const c = openFileCredentials(dir, "default");
  c.put("signin", "google-client-id", "123-abc.apps.googleusercontent.com"); c.put("signin", "google-client-secret", "GOCSPX-secretvalue");
  srv = await startServer({ port: 0, dataDir: dir, serverKeyPath: join(keyDir, "automapal-orcie", "server.key"), publicHost: HOST, publicPort: 0, googleIdp: idp, clock: { now: () => new Date(nowMs) }, sessionIdleMs: 400 * DAY, sessionMaxMs: 400 * DAY });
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



const mkLink = async (w: Awaited<ReturnType<typeof world>>, body: Record<string, unknown> = {}) => {
  const r = await local(w.owner, "POST", "/api/invite-links", body);
  return { status: r.status, body: await r.json() as any };
};
const tokenOf = (url: string) => url.split("/join/")[1]!;
const joinGet = (t: string, ip = "192.0.2.10") => pub("GET", `/api/join/${t}`, [["CF-Connecting-IP", ip]]);
const audit = async (w: Awaited<ReturnType<typeof world>>) => ((await (await local(w.owner, "GET", "/api/audit")).json() as any).entries as any[]);
const room = async (w: Awaited<ReturnType<typeof world>>, title = "Open") => (await (await local(w.owner, "POST", "/api/rooms", { title, agentIds: ["echo"] })).json() as any).id as string;

describe("D113 invite links", () => {
  it("a single-use link lands the person with its grants at once; a second use is link_unknown and creates nobody", async () => {
    const w = await world();
    const r1 = await room(w);
    const made = await mkLink(w, { role: "member", canSend: true, rooms: [r1] });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ uses: 1, used: 0, state: "active", letInWithoutAsking: false, role: "member", canSend: true, rooms: [r1] });
    expect(made.body.url).toMatch(new RegExp(`^https://${HOST}/join/[A-Za-z0-9_-]{43}$`));
    const t = tokenOf(made.body.url);
    expect((await joinGet(t)).status).toBe(200);
    const ok = await w.signIn("sub-ann", "ann@example.com", "192.0.2.10", true, t);
    expect(ok.headers["location"]).toBe("/");
    expect((await sessionOf(cookieOf(ok))).status).toBe("approved");
    const row = (await w.people()).find((p) => p.email === "ann@example.com");
    expect([row.state, row.role, row.canSend, row.grants]).toEqual(["approved", "member", true, { rooms: [r1], agents: [] }]);
    expect((await joinGet(t)).status).toBe(404);
    expect(json(await joinGet(t))).toMatchObject({ code: "link_unknown" });
    const again = await pub("GET", `/api/auth/google/start?join=${t}`);
    expect(again.headers["location"]).toBe("/?join=link_unknown");
    expect((await w.people()).filter((p) => p.email === "bob@example.com")).toHaveLength(0);
    expect((await audit(w)).map((e) => e.kind)).toContain("invite.link_used");
  });

  it("a multi-use link puts each joiner in the Let in queue, unless the owner ticked letInWithoutAsking; uses run out", async () => {
    const w = await world();
    const queued = tokenOf((await mkLink(w, { uses: 3 })).body.url);
    const r = await w.signIn("sub-cy", "cy@example.com", "192.0.2.11", true, queued);
    expect(r.headers["location"]).toBe("/");
    expect((await w.requests()).requests.map((x: any) => x.email)).toEqual(["cy@example.com"]);
    expect((await w.people()).find((p) => p.email === "cy@example.com").state).toBe("pending");
    const open = tokenOf((await mkLink(w, { uses: 2, letInWithoutAsking: true })).body.url);
    expect((await sessionOf(cookieOf(await w.signIn("sub-di", "di@example.com", "192.0.2.12", true, open)))).status).toBe("approved");
    expect((await sessionOf(cookieOf(await w.signIn("sub-ed", "ed@example.com", "192.0.2.13", true, open)))).status).toBe("approved");
    expect((await joinGet(open)).status).toBe(404); // both uses taken
    const list = ((await (await local(w.owner, "GET", "/api/invite-links")).json()) as any).links;
    expect(list.map((l: any) => [l.uses, l.used, l.state]).sort()).toEqual([[2, 2, "used_up"], [3, 1, "active"]]);
  });

  it("an expired or a revoked link looks exactly like an unknown one", async () => {
    const w = await world();
    const a = await mkLink(w, { days: 1 }), b = await mkLink(w, {});
    const [ta, tb] = [tokenOf(a.body.url), tokenOf(b.body.url)];
    expect((await local(w.owner, "DELETE", `/api/invite-links/${b.body.id}`)).status).toBe(204);
    nowMs += 2 * DAY;
    const unknown = await joinGet("x".repeat(43));
    for (const t of [ta, tb]) { const r = await joinGet(t); expect([r.status, r.body]).toEqual([unknown.status, unknown.body]); }
    expect(unknown.status).toBe(404);
    expect((await joinGet("short")).status).toBe(404);
    expect((await local(w.owner, "DELETE", `/api/invite-links/${b.body.id}`)).status).toBe(404);
  });

  it("revoking a multi-use link leaves the people already waiting in Let in; the list says why each ended link ended, and drops it after 30 days", async () => {
    const w = await world();
    const made = await mkLink(w, { uses: 5 });
    await w.signIn("sub-jo", "jo@example.com", "192.0.2.31", true, tokenOf(made.body.url));
    const exp = await mkLink(w, { days: 1 });
    const used = await mkLink(w, { uses: 1, letInWithoutAsking: true });
    await w.signIn("sub-kai", "kai@example.com", "192.0.2.32", true, tokenOf(used.body.url));
    const states = async () => Object.fromEntries(((await (await local(w.owner, "GET", "/api/invite-links")).json()) as any).links.map((l: any) => [l.id, l.state]));
    nowMs += 2 * DAY;
    expect((await local(w.owner, "DELETE", `/api/invite-links/${made.body.id}`)).status).toBe(204); // revoked on day 2
    expect((await w.requests()).requests.map((x: any) => x.email)).toEqual(["jo@example.com"]);
    expect(await states()).toEqual({ [made.body.id]: "revoked", [exp.body.id]: "expired", [used.body.id]: "used_up" });
    nowMs += 29.5 * DAY;
    expect(await states()).toEqual({ [made.body.id]: "revoked" }); // the expired and the used-up one are past 30 days; the revoked one was revoked later
    nowMs += DAY; // day 32.5
    expect(await states()).toEqual({});
  });

  it("the token is in no list answer, no audit line and no database row in clear", async () => {
    const w = await world();
    const made = await mkLink(w, { uses: 2 });
    const t = tokenOf(made.body.url);
    const list = await (await local(w.owner, "GET", "/api/invite-links")).text();
    expect(list).not.toContain(t); expect(list).not.toContain("url");
    expect(JSON.stringify(await audit(w))).not.toContain(t);
    await w.signIn("sub-fay", "fay@example.com", "192.0.2.10", true, t);
    expect(JSON.stringify(await audit(w))).not.toContain(t);
    const db = readFileSync(join(dir, "orcie.db")); const wal = (() => { try { return readFileSync(join(dir, "orcie.db-wal")); } catch { return Buffer.alloc(0); } })();
    expect(db.includes(t) || wal.includes(t)).toBe(false);
  });

  it("the owner or a member using a link is refused already_member and no use is spent; a blocked person stays blocked", async () => {
    const w = await world();
    const t = tokenOf((await mkLink(w, { uses: 2, letInWithoutAsking: true })).body.url);
    await w.signIn("sub-gus", "gus@example.com", "192.0.2.10", true, t); // takes one use
    const again = await w.signIn("sub-gus", "gus@example.com", "192.0.2.10", true, t);
    expect(again.headers["location"]).toBe("/?join=already_member");
    expect(cookieOf(again)).toBe("");
    const list = () => (async () => ((await (await local(w.owner, "GET", "/api/invite-links")).json()) as any).links)();
    expect((await list())[0].used).toBe(1);
    // A blocked (disabled) person is refused as before, and the link is not touched.
    const gus = (await w.people()).find((p) => p.email === "gus@example.com");
    expect((await local(w.owner, "PATCH", `/api/people/${gus.id}`, { state: "disabled" })).status).toBeLessThan(300);
    const blocked = await w.signIn("sub-gus", "gus@example.com", "192.0.2.10", true, t);
    expect(blocked.headers["location"]).toBe("/?signin=disabled");
    expect((await list())[0].used).toBe(1);
  });

  it("a link revoked after the sign-in started, but before it came back, admits nobody", async () => {
    const w = await world();
    const made = await mkLink(w, { letInWithoutAsking: true, uses: 5 });
    const t = tokenOf(made.body.url);
    const r = await w.signIn("sub-ivo", "ivo@example.com", "192.0.2.10", true, t, async () => { expect((await local(w.owner, "DELETE", `/api/invite-links/${made.body.id}`)).status).toBe(204); });
    expect(r.headers["location"]).toBe("/?join=link_unknown");
    expect(cookieOf(r)).toBe("");
    expect((await w.people()).filter((p) => p.email === "ivo@example.com")).toHaveLength(0);
  });

  it("two people racing for the last use admit exactly one", async () => {
    const w = await world();
    const t = tokenOf((await mkLink(w, { uses: 1 })).body.url);
    const results = await Promise.all([w.signIn("sub-h1", "h1@example.com", "192.0.2.21", true, t), w.signIn("sub-h2", "h2@example.com", "192.0.2.22", true, t)]);
    expect(results.map((r) => r.headers["location"]).sort()).toEqual(["/", "/?join=link_unknown"]);
    expect((await w.people()).filter((p) => /^h[12]@/.test(p.email) && p.state === "approved")).toHaveLength(1);
  });

  it("is owner-only and checks its body: bad uses, days, extra fields and unknown rooms are refused", async () => {
    const w = await world();
    for (const body of [{ uses: 0 }, { uses: 26 }, { days: 31 }, { days: 0 }, { uses: 1.5 }, { letInWithoutAsking: "yes" }, { email: "a@b.c" }, { rooms: ["nope"] }, { agents: ["hr"] }, { agents: ["nobody"] }, { role: "admin" }]) {
      expect((await mkLink(w, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await mkLink(w, { uses: 25, days: 30 })).status).toBe(201);
    expect((await pub("POST", "/api/invite-links", [["Origin", ORIGIN], ["content-type", "application/json"]], "{}")).status).toBeGreaterThanOrEqual(401);
    expect((await pub("GET", "/api/invite-links")).status).toBeGreaterThanOrEqual(401);
  });

  it("the join answer is rate-limited per address", async () => {
    const w = await world(); void w;
    let last = 0;
    for (let i = 0; i < 40; i++) last = (await joinGet("y".repeat(43), "192.0.2.77")).status;
    expect(last).toBe(429);
    expect((await joinGet("y".repeat(43), "192.0.2.78")).status).toBe(404); // another address is not affected
  });
});
