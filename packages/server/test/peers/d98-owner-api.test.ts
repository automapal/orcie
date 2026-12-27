// D98 owner API (backend-dev): GET/POST /api/peers/invites, accept, decline and cancel, against a stub PairingStore.
// QA's list for this hash: 2FA on all five routes; members and requests without CSRF refused; Accept recorded as
// pairing_approved; a decline reads as `waiting` (then `not_accepted`) to the sender; `code` only in state `code`; no
// fingerprint, key or Google address in a view or the event; the `invites` event reaches the owner's stream only.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { OWNER_ONLY_EVENT_TYPES } from "@orcie/contract";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { InviteError, type InviteErrorCode, type PairingStore } from "../../src/ports.js";
import { ownerSession } from "../../test-support/browser-auth.js";

let dir = "", srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
type S = { cookie: string; csrf: string; id?: string };
const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
const ctl = (method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, {
  method, headers: { authorization: `Bearer ${token()}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});
async function login(as: unknown): Promise<S> {
  const r = await ctl("POST", "/api/test/login", as);
  const cookie = (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
  const me = await (await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).json() as any;
  return { cookie, csrf: me.csrfToken, id: me.personId };
}
const call = (s: S, method: string, path: string, body?: unknown, csrf = true) => fetch(`${srv!.url}${path}`, {
  method, headers: { cookie: s.cookie, ...(csrf ? { "x-csrf-token": s.csrf } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});
const json = async (r: Response) => r.json() as Promise<any>;

const DAY = 24 * 3600_000;
const later = () => new Date(Date.now() + 7 * DAY).toISOString();
const SECRET_BITS = { fingerprint: "SHA256:aaaabbbbccccdddd", key: "a2V5LWJ5dGVzLW9mLXRoZS1wZWVy", nonce: "bm9uY2U", email: "someone@example.com", googleEmail: "someone@example.com" };

/** A PairingStore that records each call; its items carry extra fields the owner API must never pass on. */
function stubStore() {
  let listeners: Array<() => void> = [];
  const s = {
    calls: [] as string[],
    fail: undefined as unknown,
    items: [] as any[],
    list() { s.calls.push("list"); return s.items; },
    async start(name: string) {
      s.calls.push(`start ${name}`);
      if (s.fail) throw s.fail;
      const v = { id: `inv${s.items.length + 1}`, direction: "out", name, state: "waiting", expiresAt: later(), ...SECRET_BITS };
      s.items.push(v);
      return v;
    },
    async accept(id: string) {
      s.calls.push(`accept ${id}`);
      if (s.fail) throw s.fail;
      const v = s.items.find((x) => x.id === id && x.direction === "in");
      if (!v) return undefined;
      v.state = "confirming"; delete v.code;
      return v;
    },
    async decline(id: string) { s.calls.push(`decline ${id}`); if (s.fail) throw s.fail; return s.items.some((x) => x.id === id && x.direction === "in"); },
    async cancel(id: string) { s.calls.push(`cancel ${id}`); if (s.fail) throw s.fail; return s.items.some((x) => x.id === id && x.direction === "out"); },
    onChange(f: () => void) { listeners.push(f); return () => { listeners = listeners.filter((x) => x !== f); }; },
    fire() { for (const f of listeners) f(); },
  };
  return s;
}
type Stub = ReturnType<typeof stubStore>;

async function world(pairing: Stub | undefined = stubStore()) {
  dir = mkdtempSync(join(tmpdir(), "orcie-d98o-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, ...(pairing ? { pairing: pairing as unknown as PairingStore } : {}) });
  const owner = await ownerSession(srv.url, dir, true); // 2FA set up and passed
  return { owner, pairing: pairing! };
}
const incoming = (over: Record<string, unknown> = {}) => ({ id: "in1", direction: "in", name: "beta", state: "code", code: "271142", expiresAt: later(), ...SECRET_BITS, ...over });

/** The five routes, each with a body it accepts. */
const ROUTES: Array<[string, string, unknown]> = [
  ["GET", "/api/peers/invites", undefined],
  ["POST", "/api/peers/invites", { name: "beta" }],
  ["POST", "/api/peers/invites/in1/accept", {}],
  ["POST", "/api/peers/invites/in1/decline", {}],
  ["DELETE", "/api/peers/invites/out1", undefined],
];

/** Events on a stream for `ms` milliseconds after `during` ran. */
async function streamEvents(s: S, during: () => void | Promise<void>, ms = 600): Promise<any[]> {
  const ac = new AbortController();
  const r = await fetch(`${srv!.url}/api/events`, { headers: { cookie: s.cookie }, signal: ac.signal });
  expect(r.status).toBe(200);
  const reader = r.body!.getReader(); const dec = new TextDecoder(); let buf = "";
  const out: any[] = [];
  const reading = (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buf += dec.decode(value, { stream: true });
        let i: number;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
          for (const line of chunk.split("\n")) if (line.startsWith("data:")) { try { out.push(JSON.parse(line.slice(5))); } catch { /* not JSON */ } }
        }
      }
    } catch { /* aborted */ }
  })();
  await new Promise((r) => setTimeout(r, 150));
  await during();
  await new Promise((r) => setTimeout(r, ms));
  ac.abort(); await reading;
  return out;
}

describe("D98 owner API: invites", () => {
  it("GET wraps the list as {invites}; each view has only id, direction, name, state, code (in state code only) and expiresAt", async () => {
    const { owner, pairing } = await world();
    pairing.items.push(incoming(), incoming({ id: "in2", state: "confirming", code: "111111" }), { id: "out1", direction: "out", name: "gamma", state: "code", code: "222222", expiresAt: later(), ...SECRET_BITS });
    const r = await call(owner, "GET", "/api/peers/invites");
    expect(r.status).toBe(200);
    const text = await r.text();
    for (const v of Object.values(SECRET_BITS)) expect(text).not.toContain(v);
    const b = JSON.parse(text);
    expect(Object.keys(b)).toEqual(["invites"]);
    expect(b.invites).toEqual([
      { id: "in1", direction: "in", name: "beta", state: "code", code: "271142", expiresAt: expect.any(String) },
      { id: "in2", direction: "in", name: "beta", state: "confirming", expiresAt: expect.any(String) },
      { id: "out1", direction: "out", name: "gamma", state: "code", code: "222222", expiresAt: expect.any(String) },
    ]);
  });

  it("a sender never sees a decline: `declined` reads as waiting until the invite's time is up, then not_accepted", async () => {
    const { owner, pairing } = await world();
    pairing.items.push(
      { id: "out1", direction: "out", name: "beta", state: "declined", code: "123456", expiresAt: later() },
      { id: "out2", direction: "out", name: "gamma", state: "declined", expiresAt: new Date(Date.now() - DAY).toISOString() },
      { id: "out3", direction: "out", name: "delta", state: "expired" },
    );
    const b = await json(await call(owner, "GET", "/api/peers/invites"));
    expect(b.invites.map((v: any) => [v.id, v.state, v.code])).toEqual([["out1", "waiting", undefined], ["out2", "not_accepted", undefined], ["out3", "waiting", undefined]]);
    // A receiver state the record does not have reads as failed, never as something the page would act on.
    pairing.items.splice(0, 3, incoming({ state: "accepted" }));
    expect((await json(await call(owner, "GET", "/api/peers/invites"))).invites[0]).toMatchObject({ state: "failed" });
    expect((await json(await call(owner, "GET", "/api/peers/invites"))).invites[0].code).toBeUndefined();
  });

  it("a code that is not six digits is left out", async () => {
    const { owner, pairing } = await world();
    pairing.items.push(incoming({ code: "12345" }), incoming({ id: "in2", code: "123 456" }), incoming({ id: "in3", code: 271142 }));
    const b = await json(await call(owner, "GET", "/api/peers/invites"));
    expect(b.invites.map((v: any) => v.code)).toEqual([undefined, undefined, undefined]);
  });

  it("POST {name} starts an invite and answers {invite}; a badly formed name is 400 name_invalid and the record is not asked", async () => {
    const { owner, pairing } = await world();
    const r = await call(owner, "POST", "/api/peers/invites", { name: "beta" });
    expect(r.status).toBe(201);
    const b = await json(r);
    expect(b).toEqual({ invite: { id: "inv1", direction: "out", name: "beta", state: "waiting", expiresAt: expect.any(String) } });
    for (const bad of [{ name: "B" }, { name: "Beta" }, { name: "-beta" }, { name: "a".repeat(33) }]) {
      const x = await call(owner, "POST", "/api/peers/invites", bad);
      expect([x.status, (await json(x)).error]).toEqual([400, "name_invalid"]);
    }
    for (const bad of [{}, { name: 3 }, { name: "beta", extra: 1 }, []]) expect((await call(owner, "POST", "/api/peers/invites", bad)).status).toBe(400);
    expect(pairing.calls.filter((c) => c.startsWith("start"))).toEqual(["start beta"]);
  });

  it("each refusal of the record answers its agreed status; any other failure is 502 cloud_unreachable", async () => {
    const { owner, pairing } = await world();
    const table: Array<[InviteErrorCode, number]> = [
      ["name_unknown", 404], ["self_invite", 400], ["already_open", 409], ["invite_blocked", 409], ["invite_ended", 409],
      ["rate_limited", 429], ["cloud_unreachable", 502], ["no_name", 409],
    ];
    for (const [code, status] of table) {
      pairing.fail = new InviteError(code);
      const r = await call(owner, "POST", "/api/peers/invites", { name: "beta" });
      expect([code, r.status, await json(r)]).toEqual([code, status, { error: code, code }]);
    }
    for (const other of [new InviteError("out_of_order" as InviteErrorCode), new Error("socket hang up"), "x"]) {
      pairing.fail = other;
      const r = await call(owner, "POST", "/api/peers/invites", { name: "beta" });
      expect([r.status, (await json(r)).error]).toEqual([502, "cloud_unreachable"]);
    }
  });

  it("Accept is recorded as pairing_approved and answers {invite}; an unknown id or an outgoing one is 404 invite_ended", async () => {
    const { owner, pairing } = await world();
    pairing.items.push(incoming(), { id: "out1", direction: "out", name: "gamma", state: "waiting" });
    const r = await call(owner, "POST", "/api/peers/invites/in1/accept", {});
    expect(r.status).toBe(200);
    expect(await json(r)).toEqual({ invite: { id: "in1", direction: "in", name: "beta", state: "confirming", expiresAt: expect.any(String) } });
    const audit = (await json(await call(owner, "GET", "/api/audit?kind=access.sensitive"))).entries.map((e: any) => e.detail);
    expect(audit).toEqual([expect.stringMatching(/^pairing_approved name beta/)]);
    for (const id of ["nope", "out1"]) {
      const x = await call(owner, "POST", `/api/peers/invites/${id}/accept`, {});
      expect([x.status, (await json(x)).error]).toEqual([404, "invite_ended"]);
    }
    pairing.fail = new InviteError("invite_ended");
    const ended = await call(owner, "POST", "/api/peers/invites/in1/accept", {});
    expect([ended.status, (await json(ended)).error]).toEqual([409, "invite_ended"]);
    // A second press while confirming answers the view again and is not a second approval: still one row.
    pairing.fail = undefined;
    const second = await call(owner, "POST", "/api/peers/invites/in1/accept", {});
    expect([second.status, (await json(second)).invite.state]).toEqual([200, "confirming"]);
    // Only the one Accept that moved the invite out of `code` is recorded.
    expect((await json(await call(owner, "GET", "/api/audit?kind=access.sensitive"))).entries).toHaveLength(1);
    expect((await call(owner, "POST", "/api/peers/invites/in1/accept", { yes: true })).status).toBe(400);
  });

  it("two Accept presses at once write exactly one pairing_approved row (the record flips to confirming before its first await)", async () => {
    const { owner, pairing } = await world();
    pairing.items.push(incoming());
    // As the record does: the state changes synchronously, then the `confirm` send is awaited.
    pairing.accept = async (id: string) => {
      pairing.calls.push(`accept ${id}`);
      const v = pairing.items.find((x) => x.id === id && x.direction === "in");
      if (!v) return undefined;
      v.state = "confirming"; delete v.code;
      await new Promise((r) => setTimeout(r, 50));
      return v;
    };
    const [a, b] = await Promise.all([call(owner, "POST", "/api/peers/invites/in1/accept", {}), call(owner, "POST", "/api/peers/invites/in1/accept", {})]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(pairing.calls.filter((c) => c.startsWith("accept"))).toHaveLength(2);
    expect((await json(await call(owner, "GET", "/api/audit?kind=access.sensitive"))).entries).toHaveLength(1);
  });

  it("decline takes an incoming invite and cancel an outgoing one (204); the other direction or an unknown id is 404 invite_ended", async () => {
    const { owner, pairing } = await world();
    pairing.items.push(incoming(), { id: "out1", direction: "out", name: "gamma", state: "waiting" });
    expect((await call(owner, "POST", "/api/peers/invites/in1/decline", {})).status).toBe(204);
    expect((await call(owner, "DELETE", "/api/peers/invites/out1")).status).toBe(204);
    for (const [m, p] of [["POST", "/api/peers/invites/out1/decline"], ["DELETE", "/api/peers/invites/in1"], ["POST", "/api/peers/invites/nope/decline"], ["DELETE", "/api/peers/invites/nope"]] as const) {
      const x = await call(owner, m, p, m === "POST" ? {} : undefined);
      expect([p, x.status, (await json(x)).error]).toEqual([p, 404, "invite_ended"]);
    }
    expect((await json(await call(owner, "GET", "/api/audit?kind=access.sensitive"))).entries).toEqual([]);
  });

  it("2FA: with two-step sign-in set up and not passed, all five routes answer 403 2fa_required and the record is not asked", async () => {
    const { pairing } = await world();
    pairing.items.push(incoming(), { id: "out1", direction: "out", name: "gamma", state: "waiting" });
    const notPassed = await login({ as: "owner" });
    for (const [m, p, body] of ROUTES) {
      const r = await call(notPassed, m, p, body);
      expect([m, p, r.status, (await json(r)).error]).toEqual([m, p, 403, "2fa_required"]);
    }
    expect(pairing.calls).toEqual([]);
  });

  it("a member, a pending person and a request without CSRF get nothing from the five routes", async () => {
    const { owner, pairing } = await world();
    pairing.items.push(incoming(), { id: "out1", direction: "out", name: "gamma", state: "waiting" });
    const mia = await login({ as: "person", email: "mia@example.com" });
    const pending = await login({ as: "person", email: "pat@example.com" });
    expect((await call(owner, "PATCH", `/api/people/${mia.id}`, { state: "approved" })).status).toBe(200);
    expect((await call(owner, "PUT", `/api/people/${mia.id}/access`, { role: "member", canSend: true, rooms: [], agents: [] })).status).toBe(200);
    for (const [m, p, body] of ROUTES) {
      expect([m, p, (await call(mia, m, p, body)).status]).toEqual([m, p, 404]); // an owner route does not exist for a member
      expect([m, p, (await call(pending, m, p, body)).status]).toEqual([m, p, 403]);
      if (m !== "GET") expect([m, p, (await call(owner, m, p, body, false)).status]).toEqual([m, p, 403]);
    }
    expect(pairing.calls).toEqual([]);
  });

  it("the `invites` event counts incoming invites showing their code; it reaches the owner's stream and never a member's", async () => {
    const { owner, pairing } = await world();
    expect(OWNER_ONLY_EVENT_TYPES).toContain("invites");
    const open = (await json(await call(owner, "POST", "/api/rooms", { title: "Open", agentIds: [] }))).id as string;
    const mia = await login({ as: "person", email: "mia@example.com" });
    expect((await call(owner, "PATCH", `/api/people/${mia.id}`, { state: "approved" })).status).toBe(200);
    expect((await call(owner, "PUT", `/api/people/${mia.id}/access`, { role: "member", canSend: true, rooms: [open], agents: [] })).status).toBe(200);
    pairing.items.push(incoming(), incoming({ id: "in2", state: "confirming" }), { id: "out1", direction: "out", name: "gamma", state: "code", code: "222222" });
    const seen = await streamEvents(owner, () => pairing.fire());
    const inv = seen.filter((e) => e.type === "invites");
    expect(inv).toHaveLength(1);
    expect(inv[0]).toMatchObject({ type: "invites", waiting: 1 });
    expect(Object.keys(inv[0]).sort()).toEqual(["id", "type", "waiting"]);
    // The member's stream is live (a line in a room they were given reaches it) and the invite event does not.
    const theirs = await streamEvents(mia, async () => { pairing.fire(); await call(owner, "POST", `/api/conversations/${open}/messages`, { text: "hello room", clientMessageId: "c1" }); });
    expect(theirs.some((e) => e.type === "message" && e.message?.text === "hello room")).toBe(true);
    expect(theirs.filter((e) => e.type === "invites")).toEqual([]);
  });

  it("features.invites: on for the owner once the invite record is wired, off for a member (the page calls the routes only when on)", async () => {
    const { owner } = await world();
    const feats = async (x: S) => (await json(await fetch(`${srv!.url}/api/session`, { headers: { cookie: x.cookie } }))).features;
    expect((await feats(owner)).invites).toBe(true);
    expect((await feats(owner)).drain).toBe(true); // #453: the update banner reads GET /api/drain only with this
    const mia = await login({ as: "person", email: "mia@example.com" });
    expect((await call(owner, "PATCH", `/api/people/${mia.id}`, { state: "approved" })).status).toBe(200);
    expect((await call(owner, "PUT", `/api/people/${mia.id}/access`, { role: "member", canSend: true, rooms: [], agents: [] })).status).toBe(200);
    expect((await feats(mia)).invites).toBe(false);
    expect((await feats(mia)).drain).toBeUndefined();
  });

  it("with no invite record wired, GET answers 501 (the page hides the section) and the four writes 503, both invites_unavailable", async () => {
    dir = mkdtempSync(join(tmpdir(), "orcie-d98o-"));
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true });
    const owner = await ownerSession(srv.url, dir, true);
    expect((await json(await fetch(`${srv.url}/api/session`, { headers: { cookie: owner.cookie } }))).features.invites).toBe(false);
    const g = await call(owner, "GET", "/api/peers/invites");
    expect([g.status, await json(g)]).toEqual([501, { error: "invites_unavailable", code: "invites_unavailable" }]);
    for (const [m, p, body] of ROUTES.slice(1)) {
      const r = await call(owner, m, p, body);
      expect([p, r.status, (await json(r)).error]).toEqual([p, 503, "invites_unavailable"]);
    }
  });
});
