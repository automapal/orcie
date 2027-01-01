// #1639 acceptance audit [automapal-orcie-be] (lead #637): room search, and per-person Pinned rooms at the top of the sidebar.
// One test per acceptance criterion, plus the scope lines (Ctrl/Cmd+K, DMs and agents, archived rooms marked, Pin in the menu).
// A plain `it` is a criterion main meets; `it.fails` marks a gap, with its reason in the title, and turns red once the fix lands
// (then drop `.fails`). The server half goes through the API; the web half runs the sidebar's own matcher (apps/web/src/pins.ts)
// over what the API lists, and reads the web source and i18n for wiring.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";

const web = new URL("../../../../apps/web/src/", import.meta.url);
const src = (f: string) => readFileSync(new URL(f, web), "utf8");
const strings = (locale: string) => JSON.parse(src(`i18n/${locale}.json`)) as Record<string, string>;
type Matcher = <C extends { readonly title: string }>(list: readonly C[], query: string, names?: (c: C) => readonly (string | undefined)[]) => C[];
const matcher = async () => (await import(new URL("pins.ts", web).href)).matchConversations as Matcher;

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
const pin = (s: S, ids: string[]) => call(s, "PUT", "/api/me/pins", { pins: ids });
const rooms = async (s: S) => ((await json(await call(s, "GET", "/api/conversations"))).conversations as any[]).filter((c) => c.kind === "room") as { id: string; title: string }[];

async function boot() {
  dir = mkdtempSync(join(tmpdir(), "orcie-1639a-")); dirs.push(dir);
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true });
  const owner = await login({ as: "owner" });
  const room = async (title: string) => (await json(await call(owner, "POST", "/api/rooms", { title, agentIds: ["echo"] }))).id as string;
  const person = async (email: string, role: "member" | "viewer", grant: string[]) => {
    const p = await login({ as: "person", email });
    expect((await call(owner, "PATCH", `/api/people/${p.id}`, { state: "approved" })).status).toBe(200);
    expect((await call(owner, "PUT", `/api/people/${p.id}/access`, { role, canSend: role === "member", rooms: grant, agents: ["echo"] })).status).toBe(200);
    return p;
  };
  return { owner, room, person };
}

describe("#1639 acceptance criteria", () => {
  it("1. with 500 rooms, 2+ characters filter in under 200 ms; Enter opens the first match, Esc clears", async () => {
    const { owner, room } = await boot();
    for (let i = 0; i < 500; i++) await room(i % 7 === 0 ? `项目 ${i} 飞书对接` : `Room number ${i}`);
    const listed = await rooms(owner);
    expect(listed.length).toBeGreaterThanOrEqual(500);
    const match = await matcher();
    for (const q of ["飞书", "number 4", "Ro"]) {
      const t0 = performance.now();
      const hits = match(listed, q);
      expect(performance.now() - t0, q).toBeLessThan(200);
      expect(hits.length, q).toBeGreaterThan(0);
    }
    const side = src("Sidebar.tsx");
    expect(side).toMatch(/e\.key === "Escape" && query !== ""\)[^\n]*setQuery\(""\)/);
    expect(side).toMatch(/e\.key === "Enter" && q !== ""[\s\S]{0,400}onSelect\(first\)/);
  }, 120_000);

  it("2. search never returns a room the person can't see (member and guest)", async () => {
    const { owner, room, person } = await boot();
    const a = await room("Alpha plans"), b = await room("Beta plans"), secret = await room("Secret plans");
    const mia = await person("mia@example.com", "member", [a, b]);
    const gus = await person("gus@example.com", "viewer", [a]);
    for (const cid of [a, b, secret]) expect((await call(owner, "POST", `/api/conversations/${cid}/messages`, { text: `plans for ${cid}`, clientMessageId: `m-${cid}` })).status).toBe(201);
    await srv!.idle();
    const match = await matcher();
    for (const [p, sees] of [[mia, [a, b]], [gus, [a]]] as const) {
      const listed = await rooms(p);
      expect(listed.map((c) => c.id).sort()).toEqual([...sees].sort());
      expect(match(listed, "plans").map((c) => c.id).sort()).toEqual([...sees].sort());
      expect(match(listed, "Secret")).toEqual([]);
      const found = ((await json(await call(p, "GET", "/api/search?q=plans"))).results as any[]).map((h) => h.conversationId);
      expect(found).not.toContain(secret);
      expect(found.every((cid) => (sees as readonly string[]).includes(cid))).toBe(true);
    }
  });

  it("3. Chinese and English names both match by substring (飞书 finds 飞书对接)", async () => {
    const { owner, room } = await boot();
    const zh = await room("飞书对接"), en = await room("Feishu bridge"), other = await room("周报");
    const listed = await rooms(owner);
    const match = await matcher();
    const ids = (q: string) => match(listed, q).map((c) => c.id);
    expect(ids("飞书")).toEqual([zh]);
    expect(ids("对接")).toEqual([zh]);
    expect(ids("bridge")).toEqual([en]);
    expect(ids("FEISHU")).toEqual([en]);
    expect(ids("shu br")).toEqual([en]);
    expect(ids("周")).toEqual([other]);
  });

  it("4. member A pins 3 rooms: on top for A on every device, in A's order; member B unchanged", async () => {
    const { room, person } = await boot();
    const r = [await room("One"), await room("Two"), await room("Three"), await room("Four")];
    const ann = await person("ann@example.com", "member", r);
    const bob = await person("bob@example.com", "member", r);
    expect((await pin(ann, [r[2]!, r[0]!, r[1]!])).status).toBe(200);
    expect(await pins(ann)).toEqual([r[2], r[0], r[1]]);
    expect(await pins(bob)).toEqual([]);
    // A phone signs in as its own session: the same pins, in the same order (they live on the server, not in the browser).
    const phone = await login({ as: "person", email: "ann@example.com" });
    expect(phone.id).toBe(ann.id);
    expect(await pins(phone)).toEqual([r[2], r[0], r[1]]);
    // The sidebar (the same component on a phone) lists Pinned first, in the saved order, and not again under Rooms.
    const side = src("Sidebar.tsx");
    expect(side).toMatch(/pinnedShown = pinIds\.flatMap/);
    expect(side).toMatch(/c\.kind === "room" && !pinSet\.has\(c\.id\)/);
    expect(side.indexOf('id="section-pinned"')).toBeGreaterThan(0);
  });

  it("5. unpinning, and losing access to a pinned room, both remove it from Pinned", async () => {
    const { owner, room, person } = await boot();
    const r = [await room("One"), await room("Two"), await room("Three")];
    const ann = await person("ann@example.com", "member", r);
    expect((await pin(ann, r)).status).toBe(200);
    expect((await pin(ann, [r[0]!, r[2]!])).status).toBe(200);
    expect(await pins(ann)).toEqual([r[0], r[2]]);
    expect((await call(owner, "PUT", `/api/people/${ann.id}/access`, { role: "member", canSend: true, rooms: [r[0], r[1]], agents: ["echo"] })).status).toBe(200);
    expect(await pins(ann)).toEqual([r[0]]);
    expect((await rooms(ann)).map((c) => c.id)).not.toContain(r[2]);
  });

  it("6. keyboard and screen readers; en and zh-CN strings", () => {
    const side = src("Sidebar.tsx"), controls = src("RoomControls.tsx");
    expect(side).toMatch(/aria-label=\{tr\("side\.search\.aria"\)\}/);
    expect(side).toMatch(/role="status" data-testid="sidebar-search-status"/);
    expect(side).toMatch(/role="status" data-testid="sidebar-pins-status"/);
    expect(side).toMatch(/aria-haspopup=\{onMenu \? "menu"/);
    expect(controls).toMatch(/data-testid="room-pin"/);
    const used = new Set([...side.matchAll(/tr\("(side\.(?:pins?\.[\w.]+|pinned|search[\w.]*|noMatches|archivedTag))"/g)].map((m) => m[1]!));
    for (const k of ["side.pinned", "side.pins.pin", "side.pins.unpin", "side.pins.moveUp", "side.pins.moveDown", "side.noMatches", "side.archivedTag", "side.search.aria"]) used.add(k);
    const en = strings("en"), zh = strings("zh-CN");
    for (const k of used) {
      expect(en[k], `en ${k}`).toBeTruthy();
      expect(zh[k], `zh-CN ${k}`).toBeTruthy();
    }
    expect(zh["side.pins.pin"]).not.toBe(en["side.pins.pin"]);
  });
});

describe("#1639 scope", () => {
  it("Pin is in the room menu and on right-click and long-press", () => {
    const side = src("Sidebar.tsx");
    expect(side).toMatch(/onContextMenu=\{onMenu \?/);
    expect(side).toMatch(/onTouchStart=\{onMenu \?[^\n]*LONG_PRESS_MS/);
    expect(src("RoomControls.tsx")).toMatch(/onPin\(!pinned\)/);
  });

  it("the sidebar search matches DM agents and member names, and finds archived rooms with a marker", () => {
    const side = src("Sidebar.tsx");
    expect(side).toMatch(/matchConversations\(conversations, query, \(c\) => \[\s*c\.kind === "owner-dm" \? byDm\.get\(c\.id\)\?\.name : undefined, memberName\(c\)/);
    expect(side).toMatch(/archivedShown = archivedOpen \|\| q !== ""/);
    expect(side).toMatch(/archivedTag=\{q !== "" && inArchivedList\(c\)\}/);
  });

  it("Ctrl/Cmd+K opens a search", () => {
    expect(src("Sidebar.tsx")).toMatch(/\(e\.ctrlKey \|\| e\.metaKey\) && e\.key\.toLowerCase\(\) === "k"/);
  });

  // Ctrl/Cmd+K (and a tap on the search box on a phone) opens the quick switcher, not the sidebar search; its items come from
  // App.tsx `switchItems`. #1639 gaps fixed [automapal-orcie-be]: it starts from `switcherRooms`, live rooms then archived ones.
  it("the Ctrl/Cmd+K switcher finds archived rooms, after the live ones and marked archived", () => {
    const app = src("App.tsx");
    const items = app.slice(app.indexOf("const switchItems"), app.indexOf("function openPage"));
    expect(items).not.toMatch(/unarchived\(conversations\)/);
    expect(items).toMatch(/switcherRooms\(conversations\)[^\n]*side\.archivedTag/);
  });

  it("the Ctrl/Cmd+K switcher lists member DMs (people you share a DM with)", () => {
    const app = src("App.tsx");
    const items = app.slice(app.indexOf("const switchItems"), app.indexOf("function openPage"));
    expect(items).toMatch(/"member-dm"/);
  });
});
