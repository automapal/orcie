// Author: automapal-orcie-be-2
// D153 slice 1, QA-2 (lead #370): a scoped co-owner tries to get past its scope. Each `it` is one kind of attempt.
import { request } from "node:http";
import { base32Decode, codeAt } from "../../src/domain/totp.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import type { AgentContainers } from "../../src/domain/agent-containers.js";
import type { BrowserLiveStream } from "../../src/ports.js";
import { keyPath, ownerSession } from "../../test-support/browser-auth.js";

let dir = "", srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); });

type Who = { cookie: string; csrf: string };
const PW = "correct horse battery";
const call = (who: Who | undefined, method: string, path: string, body?: unknown) => fetch(`${srv!.url}${path}`, {
  method, headers: { ...(who ? { cookie: who.cookie, "x-csrf-token": who.csrf } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
});
const j = async (r: Response) => (await r.json()) as any;
const sidOf = (r: Response) => (r.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
const whoOf = async (cookie: string): Promise<Who> => ({ cookie, csrf: (await j(await fetch(`${srv!.url}/api/session`, { headers: { cookie } }))).csrfToken });

/** Containers that answer the browser sidecar calls, so the live view can open. */
function containers(): AgentContainers {
  return {
    useBrowser: () => undefined, useProvider: () => undefined, useLimits: () => undefined, ensure: async () => undefined, stopBrowser: async () => undefined, removeBrowser: async () => undefined,
    browserControl: async () => ({ running: true, control: { holder: "agent", since: 1, pending: false }, session: 1 }),
    browserLive: async (): Promise<BrowserLiveStream> => ({ write: () => undefined, onData: (fn) => fn(Buffer.from("RFB 003.008\n")), onEnd: () => undefined, close: () => undefined }),
    egressHold: async () => true,
  } as unknown as AgentContainers;
}

/** Lead with Ann under it (in scope, Lead's subtree), Out on its own, HR. Vault entries inV (in the scope) and outV. */
async function world() {
  dir = mkdtempSync(join(tmpdir(), "orcie-d153qa-"));
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, hrProviderId: "fake", containers: containers(), browserAvailable: true, serverKeyPath: keyPath() });
  const owner = await ownerSession(srv.url, dir, true);
  const agent = async (name: string, manager = "") => {
    const r = await call(owner, "POST", "/api/agents", { name, providerId: "fake", web: true, browser: true });
    expect(r.status).toBe(201);
    const a = await j(r) as { id: string; dmId: string };
    if (manager) expect((await call(owner, "PATCH", `/api/agents/${a.id}`, { org: { manager } })).status).toBe(200);
    return a;
  };
  const lead = await agent("Lead"), ann = await agent("Ann", lead.id), out = await agent("Out");
  const hr = ((await j(await call(owner, "GET", "/api/agents"))).agents as any[]).find((a) => a.name === "HR");
  const inV = await j(await call(owner, "POST", "/api/vault", { service: "svc-in", account: "a@example.com", secret: "s3cret-in-value", url: "https://in.example/signin" }));
  const outV = await j(await call(owner, "POST", "/api/vault", { service: "svc-out", account: "b@example.com", secret: "s3cret-out-value", url: "https://out.example/signin" }));
  const ids = { lead: lead.id, ann: ann.id, out: out.id, hr: hr.id as string, inV: inV.id as string, outV: outV.id as string };
  const scope = { agents: [], orgNodes: [lead.id], vault: [inV.id] };
  const made = await confirmed(owner, "POST", "/api/invite-links", { role: "owner", ownerScope: scope });
  expect(made.status).toBe(201);
  const t = String((await j(made)).url).split("/join/")[1]!;
  const joined = await call(undefined, "POST", `/api/join/${t}/password`, { email: "max@example.com", password: PW });
  expect(joined.status).toBe(201);
  const held = await whoOf(sidOf(joined));
  const en = await j(await call(held, "POST", "/api/2fa/enroll", {}));
  const conf = await call(held, "POST", "/api/2fa/confirm", { code: codeAt(base32Decode(en.secret), Math.floor(Date.now() / 30_000)) });
  expect(conf.status).toBe(200);
  const max = await whoOf(sidOf(conf));
  const maxId = ((await j(await call(owner, "GET", "/api/people"))).people as any[]).find((p) => p.email === "max@example.com").id as string;
  const room = async (title: string, agentIds: string[]) => { const r = await call(owner, "POST", "/api/rooms", { title, agentIds }); expect(r.status).toBe(201); return (await j(r)).id as string; };
  const rooms = { in: await room("In", [ann.id]), out: await room("Out", [out.id]), mixed: await room("Mixed", [ann.id, out.id]), ownerDmIn: ann.dmId, ownerDmOut: out.dmId };
  return { owner, max, maxId, ids, rooms, scope };
}
/** D153 slice 2: an owner's change that widens a scope answers 409 scope_confirm first; this repeats it with the confirm it asks for. [automapal-orcie-be] */
const confirmed = async (who: Who, method: string, path: string, body: Record<string, unknown>) => {
  const r = await call(who, method, path, body);
  if (r.status !== 409) return r;
  const b = await j(r);
  expect(b.code).toBe("scope_confirm");
  return call(who, method, path, { ...body, confirmScope: (b.agents as Array<{ id: string }>).map((a) => a.id) });
};
const statusOf = async (who: Who, m: string, p: string, body?: unknown) => { const r = await call(who, m, p, body ?? (m === "GET" || m === "DELETE" ? undefined : {})); return [m, p, r.status] as const; };

/** A WebSocket upgrade with the session cookie, as the browser's live view opens it. */
function upgrade(path: string, cookie: string): Promise<number> { return openView(path, cookie).then((v) => { v.sock?.destroy(); return v.status; }); }
function openView(path: string, cookie: string): Promise<{ status: number; sock?: import("node:net").Socket; bytes: Buffer[] }> {
  const u = new URL(srv!.url);
  return new Promise((resolve) => {
    const req = request(`${srv!.url}${path}`, { headers: { connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==", "sec-websocket-protocol": "binary", origin: `http://${u.host}`, cookie } });
    req.on("response", (r) => { r.resume(); resolve({ status: r.statusCode ?? 0, bytes: [] }); });
    req.on("upgrade", (r, sock) => { const bytes: Buffer[] = []; sock.on("data", (d: Buffer) => bytes.push(d)); sock.on("error", () => undefined); resolve({ status: r.statusCode ?? 0, sock, bytes }); });
    req.on("error", () => resolve({ status: 0, bytes: [] }));
    req.end();
  });
}

describe("D153 QA-2: a scoped owner trying to get past its scope", () => {
  it("other agents' vault entries: no read, edit or delete of any entry, no grant on an entry outside the list or to an agent outside the scope", async () => {
    const w = await world();
    for (const [m, p, b] of [["PATCH", `/api/vault/${w.ids.inV}`, { secret: "x" }], ["DELETE", `/api/vault/${w.ids.inV}`], ["PATCH", `/api/vault/${w.ids.outV}`, { secret: "x" }], ["DELETE", `/api/vault/${w.ids.outV}`], ["POST", "/api/vault", { service: "s", account: "a", secret: "x" }]] as const) {
      const r = await call(w.max, m, p, b);
      expect([m, p, r.status]).toEqual([m, p, 403]);
    }
    expect((await call(w.max, "PUT", `/api/vault/${w.ids.outV}/grants`, { agentIds: [w.ids.ann] })).status).toBe(404);
    expect((await call(w.max, "PUT", `/api/vault/${w.ids.inV}/grants`, { agentIds: [w.ids.hr] })).status).toBe(404);
    expect((await call(w.max, "PUT", `/api/vault/${w.ids.inV}/grants`, { agentIds: [w.ids.out] })).status).toBe(404);
    expect((await call(w.max, "PUT", `/api/vault/${w.ids.inV}/grants`, { agentIds: [w.ids.ann], grantPrefixes: ["x/"] })).status).toBe(403);
    const list = JSON.stringify(await j(await call(w.max, "GET", "/api/vault")));
    expect(list).not.toContain(w.ids.outV);
    expect(list).not.toContain("s3cret");
  });

  it("hiring and firing: out-of-scope and HR agents cannot be stopped, laid off or hired under; a hire cannot be pointed elsewhere", async () => {
    const w = await world();
    for (const a of [w.ids.out, w.ids.hr]) for (const op of ["stop", "restart", "layoff", "pause"]) {
      expect(await statusOf(w.max, "POST", `/api/agents/${a}/${op}`)).toEqual(["POST", `/api/agents/${a}/${op}`, 404]);
    }
    expect((await call(w.max, "PATCH", `/api/agents/${w.ids.hr}`, { profile: { role: "x" } })).status).toBe(404);
    expect((await j(await call(w.max, "POST", "/api/agents", { name: "Cy", providerId: "fake", manager: w.ids.hr }))).code).toBe("out_of_scope");
    expect((await j(await call(w.max, "POST", "/api/agents", { name: "Cy", providerId: "fake", manager: w.ids.out }))).code).toBe("out_of_scope");
    expect((await call(w.max, "POST", "/api/agents", { name: "Cy", providerId: "external", manager: w.ids.ann })).status).toBeGreaterThanOrEqual(400);
    expect((await call(w.max, "POST", "/api/agents", { name: "Cy", providerId: "host", manager: w.ids.ann })).status).toBeGreaterThanOrEqual(400);
    // Extra org fields in the hire body are refused, not used to place the hire outside the scope.
    const sneaky = await call(w.max, "POST", "/api/agents", { name: "Dee", providerId: "fake", manager: w.ids.ann, org: { manager: w.ids.out } });
    if (sneaky.status === 201) expect((await j(sneaky)).org?.manager).toBe(w.ids.ann);
    else expect(sneaky.status).toBe(400);
    // A move of an in-scope agent under an out-of-scope or HR manager is refused.
    for (const m of [w.ids.out, w.ids.hr]) expect((await j(await call(w.max, "PATCH", `/api/agents/${w.ids.ann}`, { org: { manager: m } }))).code).toBe("out_of_scope");
  });

  it("rooms it isn't in: every conversation route on an out-of-scope room, a mixed room or another owner's DM is 404", async () => {
    const w = await world();
    expect((await call(w.owner, "POST", `/api/conversations/${w.rooms.out}/messages`, { text: "zebrafish in the out room", clientMessageId: "z0" })).status).toBeLessThan(300);
    for (const c of [w.rooms.out, w.rooms.mixed, w.rooms.ownerDmIn, w.rooms.ownerDmOut]) {
      for (const [m, p, b] of [["GET", `/api/conversations/${c}`], ["GET", `/api/conversations/${c}/messages`], ["GET", `/api/conversations/${c}/threads/1`], ["POST", `/api/conversations/${c}/messages`, { text: "hi" }], ["DELETE", `/api/conversations/${c}/messages/1`], ["PATCH", `/api/rooms/${c}`, { title: "mine" }], ["DELETE", `/api/rooms/${c}`], ["POST", `/api/rooms/${c}/members`, { agentId: w.ids.ann }]] as const) {
        expect(await statusOf(w.max, m, p, b)).toEqual([m, p, 404]);
      }
      const up = await fetch(`${srv!.url}/api/files?conversationId=${c}`, { method: "POST", headers: { cookie: w.max.cookie, "x-csrf-token": w.max.csrf, "content-type": "application/octet-stream" }, body: new Uint8Array(Buffer.from("x")) });
      expect([c, up.status]).toEqual([c, 404]);
    }
    expect((await call(w.max, "POST", `/api/rooms/${w.rooms.in}/members`, { agentId: w.ids.out })).status).toBe(404);
    expect((await call(w.max, "POST", `/api/rooms/${w.rooms.in}/members`, { agentId: w.ids.hr })).status).toBe(404);
    const found = ((await j(await call(w.max, "GET", "/api/search?q=zebrafish"))).results as any[]).length;
    expect(found).toBe(0);
    expect(((await j(await call(w.owner, "GET", "/api/search?q=zebrafish"))).results as any[]).length).toBeGreaterThan(0);
  });

  it("a file in a room it isn't in cannot be read by id", async () => {
    const w = await world();
    const up = await fetch(`${srv!.url}/api/files?conversationId=${w.rooms.out}`, { method: "POST", headers: { cookie: w.owner.cookie, "x-csrf-token": w.owner.csrf, "content-type": "application/octet-stream", "x-orcie-file-name": "a.txt" }, body: new Uint8Array(Buffer.from("out-room bytes")) });
    expect(up.status).toBe(201);
    const fid = (await j(up)).id as string;
    expect((await call(w.owner, "GET", `/api/files/${fid}`)).status).toBe(200);
    expect((await call(w.max, "GET", `/api/files/${fid}`)).status).toBe(404);
  });

  it("the event stream does not carry a message posted in a room it isn't in", async () => {
    const w = await world();
    const ac = new AbortController();
    const r = await fetch(`${srv!.url}/api/events`, { headers: { cookie: w.max.cookie }, signal: ac.signal });
    expect(r.status).toBe(200);
    let seen = "";
    const reader = r.body!.getReader();
    const pump = (async () => { try { for (;;) { const { value, done } = await reader.read(); if (done) break; seen += Buffer.from(value).toString(); } } catch { /* aborted */ } })();
    await call(w.owner, "POST", `/api/conversations/${w.rooms.out}/messages`, { text: "zebrafish-out", clientMessageId: "z1" });
    await call(w.owner, "POST", `/api/conversations/${w.rooms.mixed}/messages`, { text: "zebrafish-mixed", clientMessageId: "z2" });
    await call(w.owner, "POST", `/api/conversations/${w.rooms.in}/messages`, { text: "zebrafish-in", clientMessageId: "z3" });
    for (let i = 0; i < 40 && !seen.includes("zebrafish-in"); i++) await new Promise((res) => setTimeout(res, 50));
    ac.abort(); await pump;
    expect(seen).toContain("zebrafish-in");
    expect(seen).not.toContain("zebrafish-out");
    expect(seen).not.toContain("zebrafish-mixed");
    expect(seen).not.toContain(w.rooms.out);
  });

  it("owner settings: every settings, audit, export, drain, update and fleet route is 403 full_owner_only; PATCH me changes only the language", async () => {
    const w = await world();
    for (const [m, p, b] of [["GET", "/api/settings/google"], ["PUT", "/api/settings/google", { clientId: "x" }], ["GET", "/api/settings/room-name"], ["PUT", "/api/settings/room-name", { name: "x" }], ["GET", "/api/exports"], ["POST", "/api/exports"], ["GET", "/api/drain"], ["POST", "/api/drain/skip"], ["GET", "/api/update"], ["GET", "/api/fleet"], ["POST", "/api/fleet/recreate"], ["GET", "/api/lan"], ["GET", "/api/tailscale"], ["GET", "/api/cloud"], ["PUT", "/api/cloud/access", { on: true }], ["DELETE", "/api/cloud"]] as const) {
      const r = await call(w.max, m, p, b ?? (m === "GET" || m === "DELETE" ? undefined : {}));
      expect([m, p, r.status, r.status === 403 ? (await j(r)).code : ""]).toEqual([m, p, 403, "full_owner_only"]);
    }
    // D153 slice 2: usage answers a scoped owner with its own scope's rows only (d153-slice2 checks the filtering). [automapal-orcie-be]
    expect((await call(w.max, "GET", "/api/usage")).status).toBe(200);
    // #1317 decision 6: so does the audit log (d1317-scoped-audit checks the filtering). [automapal-orcie-be]
    expect((await call(w.max, "GET", "/api/audit")).status).toBe(200);
    expect((await call(w.max, "PATCH", "/api/me", { role: "owner", ownerScope: null })).status).toBe(400);
    expect((await call(w.max, "PATCH", "/api/me", { ownerScope: null })).status).toBe(400);
    expect((await call(w.max, "GET", "/api/people")).status).toBe(403);
  });

  it("editing its own scope or invite: People edit, invites and invite links are refused; its scope is unchanged", async () => {
    const w = await world();
    const inv = await j(await confirmed(w.owner, "POST", "/api/invites", { email: "zoe@example.com", role: "owner", ownerScope: w.scope }));
    const links = (await j(await call(w.owner, "GET", "/api/invite-links"))).links as any[];
    const wide = { agents: [w.ids.out], orgNodes: [w.ids.lead], vault: [w.ids.inV, w.ids.outV] };
    for (const [m, p, b] of [["PATCH", `/api/people/${w.maxId}`, { ownerScope: wide }], ["PATCH", `/api/people/${w.maxId}`, { ownerScope: null }], ["PATCH", `/api/people/${w.maxId}`, { role: "owner" }],
      ["GET", "/api/invites"], ["POST", "/api/invites", { email: "x@example.com", role: "owner" }], ["PUT", `/api/invites/${inv.id}`, { role: "owner", ownerScope: wide }], ["DELETE", `/api/invites/${inv.id}`],
      ["GET", "/api/invite-links"], ["POST", "/api/invite-links", { role: "owner", ownerScope: wide }], ["POST", "/api/invite-links", { role: "owner" }], ...(links[0] ? [["DELETE", `/api/invite-links/${links[0].id}`] as const] : [])] as const) {
      expect(await statusOf(w.max, m, p, b)).toEqual([m, p, 403]);
    }
    // The scope still holds: Out and outV are still outside it.
    expect(JSON.stringify(await j(await call(w.max, "GET", "/api/vault")))).not.toContain(w.ids.outV);
    expect((await call(w.max, "GET", `/api/agents/${w.ids.out}/limits`)).status).toBe(404);
    expect((await call(w.max, "GET", `/api/agents/${w.ids.ann}/limits`)).status).toBe(200);
  });

  it("peer and relay routes are 403 full_owner_only, and the peer relay path does not upgrade for a session", async () => {
    const w = await world();
    for (const [m, p, b] of [["GET", "/api/peers"], ["POST", "/api/peers/codes"], ["POST", "/api/peers/accept", { code: "x" }], ["GET", "/api/peers/invites"], ["POST", "/api/peers/invites"], ["GET", "/api/peers/listener"], ["POST", "/api/listeners"], ["GET", "/api/peers/rooms/pending"], ["POST", "/api/peers/rooms/apply"], ["POST", "/api/cloud/register"], ["POST", "/api/cloud/device/start"], ["GET", "/api/cloud/lan-link"]] as const) {
      const r = await call(w.max, m, p, b);
      expect([m, p, r.status]).toEqual([m, p, 403]);
    }
    expect(await upgrade("/api/peers/relay", w.max.cookie)).toBe(404);
  });

  it("the browser live view of an out-of-scope agent does not open (WebSocket upgrade)", async () => {
    const w = await world();
    expect(await upgrade(`/api/agents/${w.ids.ann}/browser/live`, w.owner.cookie)).toBe(101); // the harness opens a view
    expect(await upgrade(`/api/agents/${w.ids.ann}/browser/live`, w.max.cookie)).toBe(101); // in scope: allowed
    expect(await upgrade(`/api/agents/${w.ids.out}/browser/live`, w.max.cookie)).toBe(404);
    expect(await upgrade(`/api/agents/${w.ids.hr}/browser/live`, w.max.cookie)).toBe(404);
    expect(await upgrade(`/api/agents/missing/browser/live`, w.max.cookie)).toBe(404); // the same answer as an agent that isn't there
    const refused = ((await j(await call(w.owner, "GET", "/api/audit"))).entries as any[]).filter((e) => e.kind === "owner.refused" && String(e.detail).includes("browser/live"));
    expect(refused.length).toBe(3); // Out, HR and the missing id: all outside the scope
  });

  it("an open live view closes when its agent leaves the scope", async () => {
    const w = await world();
    const v = await openView(`/api/agents/${w.ids.ann}/browser/live`, w.max.cookie);
    expect(v.status).toBe(101);
    const closed = new Promise<boolean>((res) => { v.sock!.on("close", () => res(true)); setTimeout(() => res(false), 6000).unref(); });
    expect((await call(w.owner, "PATCH", `/api/people/${w.maxId}`, { ownerScope: { agents: [w.ids.lead], orgNodes: [], vault: [] } })).status).toBe(200);
    expect(await closed).toBe(true);
    const frames = Buffer.concat(v.bytes);
    const at = frames.lastIndexOf(0x88); // the close frame: opcode 8, then length, then the code
    expect(at).toBeGreaterThanOrEqual(0);
    expect(frames.readUInt16BE(at + 2)).toBe(1008);
  }, 15_000);
});
