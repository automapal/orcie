// #1639: per-person room pins (GET/PUT /api/me/pins), and a member or guest (viewer) never sees a room they can't access: not in
// the room list, not in search, not in pins. [automapal-orcie-be-4]
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MAX_PINS } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";

let dir = "", srv: RunningServer | undefined;
const dirs: string[] = [];
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
type S = { cookie: string; csrf: string; id: string };
const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
async function login(as: unknown): Promise<S> {
  const r = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify(as) });
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const me = await (await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).json() as any;
  return { cookie, csrf: me.csrfToken, id: me.personId };
}
const call = (s: S, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, { method, headers: { cookie: s.cookie, "x-csrf-token": s.csrf, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
const json = async (r: Response) => r.json() as Promise<any>;
const pins = async (s: S) => { const r = await call(s, "GET", "/api/me/pins"); expect(r.status).toBe(200); return (await json(r)).pins as string[]; };
const pin = (s: S, pins: unknown) => call(s, "PUT", "/api/me/pins", { pins });

/** The owner; rooms r1..r4 and "Secret"; member ann and member bob granted r1..r4; guest gus (viewer) granted r1 and r2. */
async function world() {
  dir = mkdtempSync(join(tmpdir(), "orcie-pins-")); dirs.push(dir);
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true });
  const owner = await login({ as: "owner" });
  const room = async (title: string) => (await json(await call(owner, "POST", "/api/rooms", { title, agentIds: ["echo"] }))).id as string;
  const r1 = await room("One"), r2 = await room("Two"), r3 = await room("Three"), r4 = await room("Four"), secret = await room("Secret");
  const person = async (email: string, role: "member" | "viewer", rooms: string[]) => {
    const p = await login({ as: "person", email });
    expect((await call(owner, "PATCH", `/api/people/${p.id}`, { state: "approved" })).status).toBe(200);
    expect((await call(owner, "PUT", `/api/people/${p.id}/access`, { role, canSend: role === "member", rooms, agents: ["echo"] })).status).toBe(200);
    return p;
  };
  const ann = await person("ann@example.com", "member", [r1, r2, r3, r4]);
  const bob = await person("bob@example.com", "member", [r1, r2, r3, r4]);
  const gus = await person("gus@example.com", "viewer", [r1, r2]);
  const access = (p: S, role: "member" | "viewer", rooms: string[]) => call(owner, "PUT", `/api/people/${p.id}/access`, { role, canSend: role === "member", rooms, agents: ["echo"] });
  return { owner, ann, bob, gus, r1, r2, r3, r4, secret, access };
}

describe("#1639 pins are per person, in the person's order", () => {
  it("member A pins 3 rooms and gets them back in A's order; member B is unchanged; another device sees the same pins", async () => {
    const w = await world();
    expect(await pins(w.ann)).toEqual([]);
    const put = await pin(w.ann, [w.r3, w.r1, w.r2]);
    expect(put.status).toBe(200);
    expect(await json(put)).toEqual({ pins: [w.r3, w.r1, w.r2] });
    expect(await pins(w.ann)).toEqual([w.r3, w.r1, w.r2]);
    expect(await pins(w.bob)).toEqual([]);
    // B pins their own; A's stay as they were.
    expect((await pin(w.bob, [w.r4, w.r1])).status).toBe(200);
    expect(await pins(w.ann)).toEqual([w.r3, w.r1, w.r2]);
    expect(await pins(w.bob)).toEqual([w.r4, w.r1]);
    // Dragging into a new order is a PUT of the new order.
    expect((await pin(w.ann, [w.r1, w.r2, w.r3])).status).toBe(200);
    expect(await pins(w.ann)).toEqual([w.r1, w.r2, w.r3]);
    // A second sign-in (another device) reads the same pins from the server.
    const again = await login({ as: "person", email: "ann@example.com" });
    expect(again.id).toBe(w.ann.id);
    expect(await pins(again)).toEqual([w.r1, w.r2, w.r3]);
    // The owner has pins of their own, which are not A's.
    expect(await pins(w.owner)).toEqual([]);
    expect((await pin(w.owner, [w.secret, w.r2])).status).toBe(200);
    expect(await pins(w.owner)).toEqual([w.secret, w.r2]);
    expect(await pins(w.ann)).toEqual([w.r1, w.r2, w.r3]);
  });

  it("unpinning removes the pin; [] clears them all", async () => {
    const w = await world();
    expect((await pin(w.ann, [w.r1, w.r2, w.r3])).status).toBe(200);
    expect((await pin(w.ann, [w.r1, w.r3])).status).toBe(200);
    expect(await pins(w.ann)).toEqual([w.r1, w.r3]);
    expect((await pin(w.ann, [])).status).toBe(200);
    expect(await pins(w.ann)).toEqual([]);
  });

  it("refuses only a malformed body (400, the stored pins stay); an unseen or unknown id and a repeat are dropped, not refused", async () => {
    const w = await world();
    expect((await pin(w.ann, [w.r2])).status).toBe(200);
    for (const bad of [undefined, "x", [1], [w.r1, null], Array.from({ length: MAX_PINS + 1 }, (_, i) => `c${i}`)]) {
      const r = await call(w.ann, "PUT", "/api/me/pins", bad === undefined ? {} : { pins: bad });
      expect(r.status).toBe(400);
      expect((await json(r)).code).toBe("bad_request");
    }
    expect((await call(w.ann, "PUT", "/api/me/pins", { pins: [w.r1], extra: 1 })).status).toBe(400);
    expect((await call(w.ann, "PUT", "/api/me/pins", { roomIds: [w.r1] })).status).toBe(400);
    expect(await pins(w.ann)).toEqual([w.r2]);
    // A room the person can't see answers like one that doesn't exist: dropped from the cleaned list.
    const put = await pin(w.ann, [w.r3, w.secret, w.r1, "no-such-room", w.r3, ""]);
    expect(put.status).toBe(200);
    expect(await json(put)).toEqual({ pins: [w.r3, w.r1] });
    expect(await pins(w.ann)).toEqual([w.r3, w.r1]);
    // A guest can't pin a room they were never granted.
    expect(await json(await pin(w.gus, [w.r3, w.r1]))).toEqual({ pins: [w.r1] });
    expect(await pins(w.gus)).toEqual([w.r1]);
  });
});

describe("#1639 leaving or losing access removes the pin", () => {
  it("a grant taken away drops the pin, and giving it back does not bring the pin back; other people's pins stay", async () => {
    const w = await world();
    expect((await pin(w.ann, [w.r3, w.r1, w.r2])).status).toBe(200);
    expect((await pin(w.bob, [w.r1, w.r2])).status).toBe(200);
    expect((await w.access(w.ann, "member", [w.r1, w.r3, w.r4])).status).toBe(200); // r2 taken away
    expect(await pins(w.ann)).toEqual([w.r3, w.r1]);
    expect((await w.access(w.ann, "member", [w.r1, w.r2, w.r3, w.r4])).status).toBe(200); // r2 given back
    expect(await pins(w.ann)).toEqual([w.r3, w.r1]);
    expect(await pins(w.bob)).toEqual([w.r1, w.r2]);
  });

  it("an access edit keeps a pinned member DM that is still visible (a DM is never a room grant)", async () => {
    const w = await world();
    const dm = ((await json(await call(w.ann, "GET", "/api/conversations"))).conversations as any[]).find((c) => c.kind === "member-dm").id as string;
    expect((await pin(w.ann, [dm, w.r1, w.r2])).status).toBe(200);
    expect((await call(w.owner, "PUT", `/api/people/${w.ann.id}/access`, { role: "member", canSend: false, rooms: [w.r1, w.r2, w.r3, w.r4], agents: ["echo"] })).status).toBe(200); // only canSend changes
    expect(await pins(w.ann)).toEqual([dm, w.r1, w.r2]);
    expect((await w.access(w.ann, "member", [w.r1, w.r3, w.r4])).status).toBe(200); // r2 taken away, the DM's agent still shared
    expect(await pins(w.ann)).toEqual([dm, w.r1]);
  });

  it("a room archived for members, or deleted, leaves the pins; the owner keeps an archived room pinned", async () => {
    const w = await world();
    expect((await pin(w.ann, [w.r1, w.r2, w.r3])).status).toBe(200);
    expect((await pin(w.owner, [w.r1, w.r2, w.r3])).status).toBe(200);
    expect((await call(w.owner, "PATCH", `/api/rooms/${w.r2}`, { archived: true })).status).toBe(200);
    expect((await call(w.owner, "PATCH", `/api/rooms/${w.r3}`, { archived: true })).status).toBe(200); // a room is archived before it is deleted
    expect((await call(w.owner, "DELETE", `/api/rooms/${w.r3}`)).status).toBeLessThan(300);
    expect(await pins(w.ann)).toEqual([w.r1]);
    expect(await pins(w.owner)).toEqual([w.r1, w.r2]);
  });

  it("a guest whose every grant is taken away has no pins", async () => {
    const w = await world();
    expect((await pin(w.gus, [w.r2, w.r1])).status).toBe(200);
    expect(await pins(w.gus)).toEqual([w.r2, w.r1]);
    expect((await w.access(w.gus, "viewer", [])).status).toBe(200);
    expect(await pins(w.gus)).toEqual([]);
  });
});

describe("#1639 a member or a guest never sees a room they can't access", () => {
  it("not in the room list, not in search, not in pins", async () => {
    const w = await world();
    for (const cid of [w.r1, w.r2, w.r3, w.secret]) {
      expect((await call(w.owner, "POST", `/api/conversations/${cid}/messages`, { text: `wombat note in ${cid}`, clientMessageId: `m-${cid}` })).status).toBe(201);
    }
    await srv!.idle();
    // The owner pins Secret: that must never leak into anyone else's pins.
    expect((await pin(w.owner, [w.secret, w.r3])).status).toBe(200);
    const sees = { ann: [w.r1, w.r2, w.r3, w.r4], gus: [w.r1, w.r2] };
    for (const [name, p] of [["ann", w.ann], ["gus", w.gus]] as const) {
      const listed = ((await json(await call(p, "GET", "/api/conversations"))).conversations as any[]).filter((c) => c.kind === "room").map((c) => c.id);
      expect(listed.sort()).toEqual([...sees[name]].sort());
      const found = ((await json(await call(p, "GET", "/api/search?q=wombat"))).results as any[]).map((h) => h.conversationId);
      expect(found.length).toBeGreaterThan(0);
      expect(found.every((cid) => sees[name].includes(cid))).toBe(true);
      expect(found).not.toContain(w.secret);
      expect((await json(await call(p, "GET", `/api/search?q=wombat&conversationId=${w.secret}`))).results).toEqual([]);
      expect(await pins(p)).toEqual([]);
      expect(await json(await pin(p, [w.secret]))).toEqual({ pins: [] });
      expect(await pins(p)).toEqual([]);
    }
  });
});
