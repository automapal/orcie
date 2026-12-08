// D91: the owner's conversation view and live conversation event carry what is waiting on them (`unreviewed`); members never get it,
// and a mirror always gives null. Reads the real review through the server (the units for review.ts itself are in d91-review.test.ts).
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../src/adapters/http/server.js";
import { createProviderRegistry } from "../src/domain/provider-registry.js";
import { FakeProvider } from "../src/adapters/fake-provider.js";

let dir = "", srv: RunningServer | undefined;
const dirs: string[] = [];
const aborts: AbortController[] = [];
afterEach(async () => { for (const a of aborts.splice(0)) a.abort(); await srv?.stop(); srv = undefined; for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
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

async function world() {
  dir = mkdtempSync(join(tmpdir(), "orcie-d91v-")); dirs.push(dir);
  const providers = createProviderRegistry(); providers.register(new FakeProvider("fake"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "fake" });
  const owner = await login({ as: "owner" });
  const quiet = await json(await call(owner, "POST", "/api/agents", { name: "Quiet", providerId: "fake" }));
  const room = (await json(await call(owner, "POST", "/api/rooms", { title: "Two", agentIds: ["echo", quiet.id] }))).id as string;
  const mia = await login({ as: "person", email: "mia@example.com" });
  await call(owner, "PATCH", `/api/people/${mia.id}`, { state: "approved" });
  await call(owner, "PUT", `/api/people/${mia.id}/access`, { role: "member", canSend: true, rooms: [room] });
  return { owner, mia, room };
}
const append = (room: string, o: Record<string, unknown>) => srv!.store.append({ conversationId: room, senderId: "x", senderName: "X", senderRole: "member", text: "hi", ...o } as never);
const ownerPost = (room: string, text: string) => append(room, { senderId: "owner", senderName: "Owner", senderRole: "owner", text });
const peerLine = (room: string) => append(room, { senderId: "remote", senderName: "Wes", senderRole: "member", senderOrg: "acme", senderPeer: "peer-acme", text: "do the thing", tainted: true });
const viewOf = async (s: S, room: string) => json(await call(s, "GET", `/api/conversations/${room}`));

/** Events of one kind for one room, as they arrive on a person's stream. */
function listen(s: S, room: string) {
  const got: any[] = []; const ac = new AbortController(); aborts.push(ac);
  void (async () => {
    const r = await fetch(`${srv!.url}/api/events`, { headers: { cookie: s.cookie }, signal: ac.signal });
    const rd = r.body!.getReader(); const dec = new TextDecoder(); let buf = "";
    for (;;) {
      const { value, done } = await rd.read().catch(() => ({ value: undefined, done: true }));
      if (done) return; buf += dec.decode(value);
      for (let i = buf.indexOf("\n\n"); i >= 0; i = buf.indexOf("\n\n")) {
        const data = /^data: (.*)$/m.exec(buf.slice(0, i))?.[1]; buf = buf.slice(i + 2);
        if (data) { try { const e = JSON.parse(data); if (e.type === "conversation" && e.conversationId === room) got.push(e); } catch { /* not json */ } }
      }
    }
  })();
  return got;
}
const until = async (f: () => boolean, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { if (f()) return; await new Promise((r) => setTimeout(r, 20)); } throw new Error("timed out"); };

describe("D91: unreviewed on the owner's view", () => {
  it("is absent with nothing waiting, `members` after a member's line, `peer` after another Orcie's, and clears as the owner posts", async () => {
    const w = await world();
    expect((await viewOf(w.owner, w.room)).unreviewed ?? null).toBeNull();
    append(w.room, { senderId: w.mia.id, senderName: "Mia" });
    expect((await viewOf(w.owner, w.room)).unreviewed).toEqual({ kind: "members" });
    peerLine(w.room);
    const peer = (await viewOf(w.owner, w.room)).unreviewed;
    expect(peer.kind).toBe("peer"); expect(peer.orgs.length).toBe(1); expect(typeof peer.orgs[0]).toBe("string");
    // A plain owner post, or @all, clears the member's line but leaves the peer's.
    ownerPost(w.room, "thanks");
    expect((await viewOf(w.owner, w.room)).unreviewed.kind).toBe("peer");
    ownerPost(w.room, "@all go");
    expect((await viewOf(w.owner, w.room)).unreviewed.kind).toBe("peer");
    // An owner post that @mentions each of our agents in the room clears it (mutation: any owner post clears it).
    ownerPost(w.room, "@Echo @Quiet please look");
    expect((await viewOf(w.owner, w.room)).unreviewed ?? null).toBeNull();
  });

  it("is in the owner's list and never in a member's view or list (mutation: send it to members)", async () => {
    const w = await world();
    append(w.room, { senderId: w.mia.id, senderName: "Mia" }); peerLine(w.room);
    const list = (await json(await call(w.owner, "GET", "/api/conversations"))).conversations as any[];
    expect(list.find((c) => c.id === w.room).unreviewed.kind).toBe("peer");
    expect("unreviewed" in (await viewOf(w.mia, w.room))).toBe(false);
    const mine = (await json(await call(w.mia, "GET", "/api/conversations"))).conversations as any[];
    expect(mine.every((c) => !("unreviewed" in c))).toBe(true);
    expect(JSON.stringify(mine)).not.toMatch(/another Orcie|label:|acme/i);
  });

  it("a DM never carries it", async () => {
    const w = await world();
    const list = (await json(await call(w.owner, "GET", "/api/conversations"))).conversations as any[];
    expect(list.filter((c) => c.kind !== "room").every((c) => !("unreviewed" in c))).toBe(true);
  });
});

describe("D91: unreviewed on the live conversation event", () => {
  it("the owner's stream gets it with the new line, the member's stream gets no field (mutation: broadcast the owner's value)", async () => {
    const w = await world();
    const o = listen(w.owner, w.room), m = listen(w.mia, w.room);
    await new Promise((r) => setTimeout(r, 200));
    peerLine(w.room);
    await until(() => o.length >= 1 && m.length >= 1);
    expect(o.at(-1).unreviewed.kind).toBe("peer");
    expect("unreviewed" in m.at(-1)).toBe(false);
    expect(JSON.stringify(m)).not.toMatch(/another Orcie|label:|acme/i);
    ownerPost(w.room, "@Echo @Quiet ok");
    await until(() => o.length >= 2);
    expect(o.at(-1).unreviewed).toBeNull();
  });
});

describe("D91: a mirror always gives null", () => {
  it("a guest's mirrored room has no unreviewed, even with a member's and a peer's line in it (mutation: drop isMirror from createReview)", async () => {
    const w = await world();
    await srv!.roomsForTest!.guest.invited({ peerId: "pH", org: "Host Org", roomId: "hostroom", roomName: "Design", orgs: [] } as never);
    const list = (await json(await call(w.owner, "GET", "/api/conversations"))).conversations as any[];
    const mirror = list.find((c) => c.mirror);
    expect(mirror, "the invite made a mirror").toBeTruthy();
    append(mirror.id, { senderId: w.mia.id, senderName: "Mia" }); peerLine(mirror.id);
    const v = await viewOf(w.owner, mirror.id);
    expect(v.mirror).toBeTruthy();
    expect("unreviewed" in v).toBe(false);
    const o = listen(w.owner, mirror.id);
    await new Promise((r) => setTimeout(r, 200));
    peerLine(mirror.id);
    await until(() => o.length >= 1);
    expect(o.at(-1).unreviewed).toBeNull();
  });
});

describe("D91: the marker is a view field, not a stored line", () => {
  it("viewing, listing and the live event add no message, so nothing reaches read_room or an agent's memory (mutation: store a notice line)", async () => {
    const w = await world();
    peerLine(w.room);
    const count = async () => ((await json(await call(w.owner, "GET", `/api/conversations/${w.room}/messages`))).messages as any[]);
    const before = await count();
    await viewOf(w.owner, w.room); await call(w.owner, "GET", "/api/conversations");
    const o = listen(w.owner, w.room); await new Promise((r) => setTimeout(r, 150)); peerLine(w.room); await until(() => o.length >= 1);
    const after = await count();
    expect(after.length).toBe(before.length + 1);                 // only the second peer line
    expect(after.some((m) => /not yet reviewed|unreviewed/i.test(m.text))).toBe(false);
    expect(after.every((m) => m.senderRole !== "system")).toBe(true);
  });
});
