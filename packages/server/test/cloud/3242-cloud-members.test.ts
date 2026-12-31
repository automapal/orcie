// #3242/#3243: the instance tells the cloud which cloud accounts are members, as the pairwise subs the cloud gave it, the full set
// each time, signed. Only approved people with a cloud sign-in link are in it. Author: automapal-orcie-be-4.
import { generateKeyPairSync, verify } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createCloudSignIn, SIGN_LAN_ADDRESS, SIGN_MEMBERS, type MemberReportAnswer } from "../../src/adapters/cloud-client.js";
import { createMemberReporter, MEMBERS_HEARTBEAT_MS, memberSubs } from "../../src/adapters/cloud-members.js";
import { openSqliteCloud } from "../../src/adapters/sqlite-cloud.js";
import { openSqlitePeople, type PeopleStore } from "../../src/adapters/sqlite-people.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const dir = () => { const d = mkdtempSync(join(tmpdir(), "orcie-3242-")); dirs.push(d); return d; };
const AT = new Date("2026-12-31T00:00:00Z");
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function client(reply: () => Response, registered = true) {
  const d = dir();
  const inst = generateKeyPairSync("ed25519"), root = generateKeyPairSync("ed25519");
  const calls: Array<{ url: string; body: string; sig: string }> = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    calls.push({ url, body: String(init.body ?? ""), sig: (init.headers as Record<string, string>)["orcie-instance-signature"] ?? "" });
    return reply();
  }) as unknown as typeof fetch;
  const store = openSqliteCloud(d);
  if (registered) store.setRegistration({ instanceId: "inst_abc", registeredAt: "2026-12-06T00:00:00Z" });
  const c = createCloudSignIn({ store, root: root.publicKey, instanceKey: inst.privateKey, instancePublic: inst.publicKey.export({ type: "spki", format: "der" }).subarray(12), nowS: () => 1_800_000_000, nowMs: () => 1_800_000_000_000, fetch: fetchFn, base: "https://cloud.test" });
  return { c, calls, inst };
}

/** A person store with: an approved cloud member, a pending cloud visitor, a disabled cloud member, an approved Google-only member,
 *  an approved email-account member and an approved cloud member. */
function people(): { p: PeopleStore; ids: Record<string, string> } {
  const p = openSqlitePeople(dir(), "w1", AT);
  const mk = (name: string, sub: string, state: "approved" | "pending" | "disabled") => {
    const x = p.create({ displayName: name, email: `${name}@example.com`, googleSub: sub }, AT);
    if (state !== "pending") p.setState(x.id, state, AT);
    return x.id;
  };
  return { p, ids: { a: mk("a", "cloud:sub-a", "approved"), pend: mk("pend", "cloud:sub-p", "pending"), off: mk("off", "cloud:sub-d", "disabled"), g: mk("g", "google-only-123", "approved"), e: mk("e", "idp:email-uid", "approved"), b: mk("b", "cloud:sub-b", "approved") } };
}

describe("#3242 reportMembers (cloud client)", () => {
  it("posts the subs to /api/v1/instances/members, signed with the members label over the exact body", async () => {
    const w = client(() => json(200, { members: 2 }));
    expect(await w.c.reportMembers(["s1", "s2"])).toEqual({ kind: "ok" });
    const call = w.calls[0]!;
    expect(call.url).toBe("https://cloud.test/api/v1/instances/members");
    const body = JSON.parse(call.body);
    expect(Object.keys(body).sort()).toEqual(["iat", "instance_id", "nonce", "subs"]); // nothing else about anyone leaves
    expect(body).toMatchObject({ instance_id: "inst_abc", subs: ["s1", "s2"], iat: 1_800_000_000 });
    expect(verify(null, Buffer.from(SIGN_MEMBERS + call.body), w.inst.publicKey, Buffer.from(call.sig, "base64url"))).toBe(true);
    expect(verify(null, Buffer.from(SIGN_LAN_ADDRESS + call.body), w.inst.publicKey, Buffer.from(call.sig, "base64url"))).toBe(false);
  });
  it("maps 429 to a wait, a refusal to its code, a failure to unreachable, and no registration to refused without a call", async () => {
    expect(await client(() => json(429, { error: "rate_limited", retry_after: 900 })).c.reportMembers([])).toEqual({ kind: "rate_limited", retryAfterS: 900 });
    expect(await client(() => json(409, { error: "no_active_name" })).c.reportMembers([])).toEqual({ kind: "refused", code: "no_active_name" });
    expect(await client(() => json(503, {})).c.reportMembers([])).toEqual({ kind: "cloud_unreachable" });
    const none = client(() => json(200, {}), false);
    expect(await none.c.reportMembers([])).toEqual({ kind: "refused", code: "not_registered" });
    expect(none.calls).toHaveLength(0);
  });
});

describe("#3242 member set", () => {
  it("holds only approved people with a cloud link: not pending, disabled, Google-only or email-account people, sorted", () => {
    expect(memberSubs(people().p)).toEqual(["sub-a", "sub-b"]);
  });
});

describe("#3242 member reporter", () => {
  function rig(o: { name?: string | undefined; id?: string | undefined } = {}) {
    const { p, ids } = people();
    let t = 1_000_000;
    const sent: string[][] = [];
    let answer: MemberReportAnswer = { kind: "ok" };
    const name = "name" in o ? o.name : "alpha", id = "id" in o ? o.id : "inst_abc";
    const r = createMemberReporter({ cloud: { instanceId: () => id, reportMembers: async (s) => { sent.push([...s]); return answer; } }, people: p, name: () => name, now: () => t });
    return { r, p, ids, sent, tick: (ms = 0) => { t += ms; return r.tick(); }, answer: (a: MemberReportAnswer) => { answer = a; } };
  }

  it("sends the set, not again while unchanged, and again once a day", async () => {
    const x = rig();
    expect(await x.tick()).toBe("sent");
    expect(x.sent).toEqual([["sub-a", "sub-b"]]);
    expect(await x.tick(60_000)).toBe("unchanged");
    expect(await x.tick(MEMBERS_HEARTBEAT_MS - 120_000)).toBe("unchanged");
    expect(await x.tick(120_000)).toBe("sent");
    expect(x.sent).toHaveLength(2);
  });

  it("a person disabled, or who loses the cloud link, is dropped and the set is sent again at once", async () => {
    const x = rig();
    await x.tick();
    x.p.setState(x.ids["a"]!, "disabled", AT);
    expect(await x.tick(1000)).toBe("sent");
    expect(x.sent.at(-1)).toEqual(["sub-b"]);
    x.p.setSub(x.ids["b"]!, null);
    expect(await x.tick(1000)).toBe("sent");
    expect(x.sent.at(-1)).toEqual([]);
    x.p.setState(x.ids["pend"]!, "approved", AT); // approving a cloud visitor adds them
    expect(await x.tick(1000)).toBe("sent");
    expect(x.sent.at(-1)).toEqual(["sub-p"]);
  });

  it("sends nothing without a registration or an active name", async () => {
    for (const o of [{ id: undefined }, { name: undefined }]) {
      const x = rig(o);
      expect(await x.tick()).toBe("skipped");
      expect(x.sent).toEqual([]);
    }
  });

  it("waits out the cloud's rate limit, backs off after a failure, and resends after forget", async () => {
    const x = rig();
    x.answer({ kind: "rate_limited", retryAfterS: 600 });
    expect(await x.tick()).toBe("failed");
    expect(await x.tick(599_000)).toBe("skipped");
    x.answer({ kind: "cloud_unreachable" });
    expect(await x.tick(1000)).toBe("failed");
    expect(await x.tick(59_000)).toBe("skipped");
    expect(await x.tick(1000)).toBe("failed"); // 60s, then 120s
    expect(await x.tick(119_000)).toBe("skipped");
    x.answer({ kind: "ok" });
    expect(await x.tick(1000)).toBe("sent");
    expect(x.sent).toHaveLength(4);
    expect(await x.tick(1000)).toBe("unchanged");
    x.r.forget();
    expect(await x.tick()).toBe("sent");
  });
});
