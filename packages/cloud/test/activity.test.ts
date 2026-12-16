// D135: the activity rollup, the 35-day rule, the nightly fold. Author: automapal-backend-dev-2.
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { inviteRequestHeaders, inviteRequestMessage } from "@orcie/contract";
import { Activity, ACTIVITY_KEEP_DAYS, cleanClient, dayOf, weekOf } from "../src/activity.js";
import { Invites } from "../src/invites.js";
import { Names } from "../src/names.js";
import { Registry } from "../src/registry.js";
import { makeCloud, rawX } from "./helpers.js";

const closers: (() => void)[] = [];
afterEach(() => { for (const f of closers.splice(0).reverse()) f(); });
const DAY = 86_400_000;
const START = Date.UTC(2026, 11, 7, 10, 0, 0); // a Monday

function world() {
  const c = makeCloud();
  let now = START;
  const db = join(c.dir, "cloud.db");
  const registry = new Registry({ dbPath: db, nowMs: () => now });
  const names = new Names({ dbPath: db, registry, nowMs: () => now });
  const activity = new Activity({ dbPath: db, nowMs: () => now });
  const invites = new Invites({ dbPath: db, registry, names, activity, nowMs: () => now });
  const raw = new DatabaseSync(db);
  closers.push(() => { raw.close(); invites.close(); activity.close(); names.close(); registry.close(); c.store.close(); rmSync(c.dir, { recursive: true, force: true }); });
  const instance = () => {
    const k = generateKeyPairSync("ed25519");
    const s = registry.start(rawX(k.publicKey), "t");
    if (!s.ok) throw new Error("start");
    const a = registry.approve(s.requestId, `google:${randomBytes(4).toString("hex")}`);
    if (!a.ok) throw new Error("approve");
    return { id: a.instanceId, key: k.privateKey };
  };
  const rows = <T,>(sql: string) => raw.prepare(sql).all() as T[];
  return { activity, registry, invites, instance, rows, raw, advance: (ms: number) => { now += ms; }, now: () => now };
}

describe("D135 activity rollup", () => {
  it("a thousand check-ins in a day are one row; the same Orcie by tunnel is a second row", () => {
    const w = world(); const a = w.instance();
    for (let i = 0; i < 1000; i++) w.activity.note(a.id, "poll");
    w.activity.note(a.id, "tunnel");
    expect(w.rows("SELECT day, via FROM activity_days ORDER BY via")).toEqual([{ day: "2026-12-07", via: "poll" }, { day: "2026-12-07", via: "tunnel" }]);
  });
  it("an id that is not a live instance writes nothing (a forged relay report, a revoked Orcie)", () => {
    const w = world(); const a = w.instance();
    w.activity.note("nobody", "tunnel");
    w.registry.revoke(a.id); w.activity.note(a.id, "poll");
    expect(w.rows("SELECT * FROM activity_days")).toEqual([]);
  });
  it("a signed mailbox call counts; an unsigned one does not", () => {
    const w = world(); const a = w.instance();
    const call = (key = a.key) => {
      const body = Buffer.alloc(0), parts = { iat: Math.floor(w.now() / 1000), nonce: randomBytes(16).toString("base64url") };
      const sig = sign(null, inviteRequestMessage({ method: "GET", path: "/api/v1/mailbox", ...parts, body }), key).toString("base64url");
      return w.invites.handle({ method: "GET", path: "/api/v1/mailbox", raw: body, headers: { ...inviteRequestHeaders(a.id, parts, sig), "orcie-version": "0.1.94", "orcie-os": "darwin" } });
    };
    expect(call(generateKeyPairSync("ed25519").privateKey).status).toBe(401);
    expect(w.rows("SELECT * FROM activity_days")).toEqual([]);
    expect(call().status).toBe(200);
    expect(w.rows("SELECT via, version, os FROM activity_days")).toEqual([{ via: "poll", version: "0.1.94", os: "darwin" }]);
  });
  it("version and OS are kept only if they look like one; anything else is unknown", () => {
    expect(cleanClient("0.1.94", "darwin")).toEqual({ version: "0.1.94", os: "darwin" });
    expect(cleanClient("0.1.94-rc.1", "win32")).toEqual({ version: "0.1.94-rc.1", os: "win32" });
    expect(cleanClient("<script>", "plan9")).toEqual({ version: "", os: "" });
    expect(cleanClient(["0.1.94"], 5)).toEqual({ version: "", os: "" });
  });
  it("a changed version the same day updates the row; an unknown one never overwrites a known one", () => {
    const w = world(); const a = w.instance();
    w.activity.note(a.id, "poll", { version: "0.1.93", os: "linux" });
    w.activity.note(a.id, "poll", { version: "0.1.94", os: "linux" });
    w.activity.note(a.id, "poll", {});
    expect(w.rows("SELECT version FROM activity_days")).toEqual([{ version: "0.1.94" }]);
  });
  it("the schema is locked: activity_days holds a day, an id, a channel, a version and an OS, and nothing else", () => {
    const w = world();
    const cols = (t: string) => w.rows<{ name: string }>(`PRAGMA table_info(${t})`).map((c) => c.name);
    expect(cols("activity_days")).toEqual(["day", "instance_id", "via", "version", "os"]);
    for (const t of ["active_counts", "cohort_counts", "client_counts"]) expect(cols(t).join()).not.toMatch(/instance|id\b|name|email|addr|ip/);
  });
});

describe("D135 the nightly fold and the 35-day rule", () => {
  it("counts a finished day, its 7 and 30 day windows; a rerun and a second night change nothing already written", () => {
    const w = world(); const a = w.instance(), b = w.instance();
    w.activity.note(a.id, "poll", { version: "0.1.94", os: "darwin" }); w.activity.note(b.id, "tunnel");
    w.advance(DAY); w.activity.note(a.id, "poll");
    w.activity.nightly(); w.activity.nightly();
    expect(w.rows("SELECT * FROM active_counts ORDER BY day")).toEqual([{ day: "2026-12-07", d1: 2, d7: 2, d30: 2 }]);
    expect(w.rows("SELECT * FROM client_counts")).toEqual([{ day: "2026-12-07", version: "0.1.94", os: "darwin", n: 1 }]);
    w.advance(DAY); w.activity.nightly();
    expect(w.rows("SELECT * FROM active_counts ORDER BY day")).toEqual([{ day: "2026-12-07", d1: 2, d7: 2, d30: 2 }, { day: "2026-12-08", d1: 1, d7: 2, d30: 2 }]);
  });
  it("NO instance id older than 35 days survives in any table", () => {
    const w = world(); const a = w.instance();
    w.activity.note(a.id, "poll", { version: "0.1.94", os: "linux" });
    for (let i = 0; i < 38; i++) { w.advance(DAY); w.activity.note(a.id, "poll"); w.activity.nightly(); }
    const cutoff = dayOf(w.now() - 35 * DAY);
    expect(w.rows<{ day: string }>("SELECT day FROM activity_days").every((r) => r.day >= cutoff)).toBe(true);
    expect(w.rows<{ n: number }>("SELECT COUNT(*) AS n FROM activity_days WHERE day < ?".replace("?", `'${cutoff}'`))[0]!.n).toBe(0);
    expect(w.rows("SELECT * FROM active_counts").length).toBeGreaterThan(25); // the counts outlive the ids
  });
  it("a revoked Orcie's rows go at the next sweep", () => {
    const w = world(); const a = w.instance(); w.activity.note(a.id, "poll");
    w.registry.revoke(a.id); w.activity.nightly();
    expect(w.rows("SELECT * FROM activity_days")).toEqual([]);
  });
  it("cohorts: only a completed week is folded, once, by the week the Orcie first linked", () => {
    const w = world(); const a = w.instance(); // linked Mon 2026-12-07
    w.activity.note(a.id, "poll");
    w.advance(3 * DAY); w.activity.nightly(); // Thu: the week is not over
    expect(w.rows("SELECT * FROM cohort_counts")).toEqual([]);
    w.advance(5 * DAY); // Tue 12-15: week 12-07 is over
    w.activity.note(a.id, "poll"); w.activity.nightly(); w.activity.nightly();
    expect(w.rows("SELECT * FROM cohort_counts")).toEqual([{ link_week: "2026-12-07", week_offset: 0, n: 1 }]);
    w.advance(7 * DAY); w.activity.nightly(); // week 12-14 over: seen on 12-15
    expect(w.rows("SELECT * FROM cohort_counts ORDER BY week_offset")).toEqual([{ link_week: "2026-12-07", week_offset: 0, n: 1 }, { link_week: "2026-12-07", week_offset: 1, n: 1 }]);
  });
  it("weekOf is the UTC Monday", () => { expect(weekOf("2026-12-13")).toBe("2026-12-07"); expect(weekOf("2026-12-07")).toBe("2026-12-07"); expect(weekOf("2026-12-14")).toBe("2026-12-14"); });
});

describe("D135 the privacy page tells what is recorded", () => {
  it("says the check-in day, the 35 days, the anonymous totals, and the version and OS", async () => {
    const { readFileSync } = await import("node:fs");
    const text = readFileSync(new URL("../../../site/privacy.html", import.meta.url), "utf8").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
    expect(text).toContain("the cloud records the day each linked Orcie checks in, with its random ID only, for up to 35 days; older data is kept only as anonymous totals");
    expect(text).toMatch(/Orcie version and operating system/);
  });
});

describe("D135 the relay's report", () => {
  it("only the relay's signature counts; a forged, stale or altered report writes nothing", async () => {
    const { createHash, createPublicKey, generateKeyPairSync: gen, sign: sg } = await import("node:crypto");
    const { createCloudServer } = await import("../src/server.js");
    const relayKey = gen("ed25519"), stranger = gen("ed25519");
    const c = makeCloud(); let now = START;
    const db = join(c.dir, "cloud.db");
    const registry = new Registry({ dbPath: db, nowMs: () => now });
    const names = new Names({ dbPath: db, registry, relayPublic: relayKey.publicKey, nowMs: () => now });
    const activity = new Activity({ dbPath: db, nowMs: () => now });
    const { server } = createCloudServer({ store: c.store, registry, names, activity, nowMs: () => now } as never);
    const raw = new DatabaseSync(db);
    closers.push(() => { server.close(); raw.close(); activity.close(); names.close(); registry.close(); c.store.close(); rmSync(c.dir, { recursive: true, force: true }); });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    void createPublicKey;
    const k = gen("ed25519"), s = registry.start(rawX(k.publicKey), "t"); if (!s.ok) throw new Error("start");
    const ap = registry.approve(s.requestId, "google:x"); if (!ap.ok) throw new Error("approve");
    const post = async (body: string, o: { key?: typeof relayKey.privateKey; iat?: number; signedBody?: string } = {}) => {
      const iat = o.iat ?? Math.floor(now / 1000);
      const sig = sg(null, Buffer.from(`orcie-c1-seen\n${iat}\n${createHash("sha256").update(o.signedBody ?? body).digest("hex")}`), o.key ?? relayKey.privateKey).toString("base64url");
      const r = await fetch(`http://127.0.0.1:${port}/api/v1/relay/seen`, { method: "POST", body, headers: { "content-type": "application/json", "orcie-relay-iat": String(iat), "orcie-relay-signature": sig } });
      return r.status;
    };
    const count = () => (raw.prepare("SELECT COUNT(*) AS n FROM activity_days WHERE via = 'tunnel'").get() as { n: number }).n;
    const good = JSON.stringify({ ids: [ap.instanceId, "ghost"] });
    expect(await post(good, { key: stranger.privateKey })).toBe(404);
    expect(await post(good, { iat: Math.floor(now / 1000) - 3600 })).toBe(404);
    expect(await post(good, { signedBody: JSON.stringify({ ids: ["other"] }) })).toBe(404);
    expect(count()).toBe(0);
    expect(await post(JSON.stringify({ ids: "x" }))).toBe(400);
    expect(await post(JSON.stringify({ ids: Array.from({ length: 1001 }, (_, i) => `i${i}`) }))).toBe(400);
    expect(await post(good)).toBe(204);
    expect(count()).toBe(1); // the real instance; "ghost" is not one
  });
});

describe("D135 the summary masks every count of 1 to 4", () => {
  it("active 1/7/30, new links, cohort active and size, linked and the client mix show null under 5 and the number from 5", () => {
    const small = world(); const a = small.instance(), b = small.instance();
    small.activity.note(a.id, "poll", { version: "0.1.94", os: "darwin" }); small.activity.note(b.id, "poll", { version: "0.1.94", os: "darwin" });
    small.advance(DAY); small.activity.nightly(); small.advance(6 * DAY); small.activity.nightly(); // the day, then the first week, folded
    const ds = small.activity.summary();
    const fold = ds.days.find((d) => d.folded && d.active1 !== 0)!;
    expect([fold.active1, fold.active7, fold.active30]).toEqual([null, null, null]);
    expect(ds.cohorts).toEqual([{ linkWeek: "2026-12-07", weekOffset: 0, active: null, of: null }]);
    expect(ds.clients).toEqual([{ version: "0.1.94", os: "darwin", dayCount: null }]);
    expect(ds.days.find((d) => d.day === "2026-12-07")!.newLinks).toBeNull();
    expect(ds.linked).toBeNull();
    expect(ds.weeks.find((w) => w.week === "2026-12-07")!.newLinks).toBeNull();
    expect(JSON.stringify(ds)).not.toContain(a.id);

    const big = world(); const ids = Array.from({ length: 6 }, () => big.instance());
    for (const i of ids) big.activity.note(i.id, "poll", { version: "0.1.94", os: "linux" });
    big.advance(DAY); big.activity.nightly(); big.advance(6 * DAY); big.activity.nightly();
    const db = big.activity.summary();
    const f2 = db.days.find((d) => d.folded && d.active1 !== 0)!;
    expect([f2.active1, f2.active7, f2.active30]).toEqual([6, 6, 6]);
    expect(db.cohorts).toEqual([{ linkWeek: "2026-12-07", weekOffset: 0, active: 6, of: 6 }]);
    expect(db.clients).toEqual([{ version: "0.1.94", os: "linux", dayCount: 6 }]);
    expect(db.days.find((d) => d.day === "2026-12-07")!.newLinks).toBe(6);
    expect(db.linked).toBe(6);
  });
});
