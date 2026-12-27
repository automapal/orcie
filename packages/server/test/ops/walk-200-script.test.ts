// [automapal-orcie-be-2] #200: scripts/walk-200.mjs `room` (step 5 by API) against two fake Orcies that enforce the owner-write
// rules the real server has (cookie, Origin, x-csrf-token), with a fake `orcie` binary for status/signin.
import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../../scripts/walk-200.mjs");
type Msg = { senderRole: string; senderName: string; senderOrg?: string; text: string };
interface Fake { stack: string; base: string; server: Server; writes: string[]; refused: string[] }

let dir = "";
let fakes: Fake[] = [];
let answers = true;
// One shared world: A hosts room r1, B holds mirror m1. Both default agents are named "Scout" (D111: @Scout reaches the poster's own).
let world: { pending: any[]; mirror: boolean; roomA: Msg[]; roomB: Msg[] };

const body = async (req: IncomingMessage) => { let s = ""; for await (const c of req) s += c; return s ? JSON.parse(s) : undefined; };
const send = (res: ServerResponse, status: number, v: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(v)); };

function handler(f: Fake, side: "A" | "B") {
  return async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", f.base); const path = url.pathname; const m = req.method ?? "GET";
    if (path === "/local-signin") { res.writeHead(302, { "set-cookie": `orcie_s=${f.stack}; Path=/; HttpOnly`, location: "/" }); res.end(); return; }
    if (req.headers.cookie !== `orcie_s=${f.stack}`) return send(res, 401, { error: "signin" });
    if (path === "/api/session") return send(res, 200, { personId: "o1", role: "owner", csrfToken: `csrf-${f.stack}` });
    if (m !== "GET") {
      if (req.headers.origin !== f.base || req.headers["x-csrf-token"] !== `csrf-${f.stack}`) { f.refused.push(`${m} ${path}`); return send(res, 403, { error: "csrf" }); }
      f.writes.push(`${m} ${path}`);
    }
    const b = m === "GET" ? undefined : await body(req);
    if (path === "/api/agents") return send(res, 200, { agents: [{ id: `ag${side}`, name: "Scout" }] });
    if (side === "A") {
      if (path === "/api/peers") return send(res, 200, { peers: [{ id: "p1", name: "Beta", state: "active" }] });
      if (path === "/api/rooms" && m === "POST") { expect(b).toEqual({ title: "walk200", agentIds: ["agA"] }); return send(res, 201, { id: "r1", title: "walk200" }); }
      if (path === "/api/conversations/r1/peers") {
        expect(b).toEqual({ peerId: "p1" });
        world.pending.push({ id: 7, kind: "invite", identifier: "walka200.user.orcie.automapal.com", roomId: "r1", title: "walk200", org: "Alpha" });
        return send(res, 200, { sharedWith: [{ peerId: "p1" }] });
      }
      if (path === "/api/conversations/r1/messages" && m === "GET") return send(res, 200, { messages: world.roomA });
      if (path === "/api/conversations/r1/messages") {
        const owner = { senderRole: "owner", senderName: "Ann", text: b.text };
        world.roomA.push(owner); world.roomB.push({ ...owner, senderOrg: "Alpha" });
        if (answers && b.text.startsWith("@Scout")) { const r = { senderRole: "agent", senderName: "Scout", text: "hello from A" }; world.roomA.push(r); world.roomB.push({ ...r, senderOrg: "Alpha" }); }
        return send(res, 201, { id: "x" });
      }
    } else {
      if (path === "/api/peers/rooms/pending") return send(res, 200, { pending: world.pending });
      if (path === "/api/peers/rooms/pending/7/answer") { expect(b).toEqual({ accept: true }); world.pending = []; world.mirror = true; return send(res, 200, {}); }
      if (path === "/api/conversations") return send(res, 200, { conversations: [{ id: "c0", title: "General" }, ...(world.mirror ? [{ id: "m1", title: "walk200", mirror: { hostOrg: "Alpha", state: "active", agents: [] } }] : [])] });
      if (path === "/api/conversations/m1/mirror/agents") { expect(b).toEqual({ agentId: "agB" }); return send(res, 200, {}); }
      if (path === "/api/conversations/m1/messages" && m === "GET") return send(res, 200, { messages: world.roomB });
      if (path === "/api/conversations/m1/messages") {
        const owner = { senderRole: "owner", senderName: "Bo", text: b.text };
        world.roomB.push(owner); world.roomA.push({ ...owner, senderOrg: "Beta" });
        if (answers && b.text.startsWith("@Scout")) { const r = { senderRole: "agent", senderName: "Scout", text: "hello from B" }; world.roomB.push(r); world.roomA.push({ ...r, senderOrg: "Beta" }); }
        return send(res, 201, { id: "y" });
      }
    }
    send(res, 404, { error: "not_found", path });
  };
}

async function fake(stack: string, side: "A" | "B"): Promise<Fake> {
  const f = { stack, base: "", writes: [], refused: [] } as unknown as Fake;
  f.server = createServer((req, res) => { handler(f, side)(req, res).catch((e) => send(res, 500, { error: String(e) })); });
  await new Promise<void>((r) => f.server.listen(0, r));
  f.base = `http://localhost:${(f.server.address() as AddressInfo).port}`;
  return f;
}

const run = (...args: string[]) => new Promise<{ code: number | null; out: string }>((done) => {
  const p = spawn(process.execPath, [SCRIPT, ...args], { env: { ...process.env, ORCIE: join(dir, "orcie"), WALK_POLL_MS: "20", WALK_WAIT_MS: "1500" }, stdio: ["ignore", "pipe", "pipe"] });
  let out = ""; p.stdout.on("data", (c) => { out += c; }); p.stderr.on("data", (c) => { out += c; });
  p.on("close", (code) => done({ code, out }));
});

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "orcie-walk200-")); answers = true;
  world = { pending: [], mirror: false, roomA: [], roomB: [] };
  fakes = [await fake("walka200", "A"), await fake("walkb200", "B")];
  const ports = Object.fromEntries(fakes.map((f) => [f.stack, f.base]));
  // The fake binary: `status --stack=X` prints the page, `signin --stack=X` the one-time local link.
  writeFileSync(join(dir, "orcie"), `#!${process.execPath}\nconst [c, s] = process.argv.slice(2); const base = ${JSON.stringify(ports)}[s.slice(8)];\n` +
    `if (!base) process.exit(2);\nconsole.log(c === "status" ? "running at " + base : "open " + base + "/local-signin?token=t1");\n`);
  chmodSync(join(dir, "orcie"), 0o755);
});
afterEach(async () => { for (const f of fakes) await new Promise((r) => f.server.close(r)); rmSync(dir, { recursive: true, force: true }); });

describe("#200 walk-200.mjs room", () => {
  it("shares, accepts, adds an agent per side and sees each side's answer on both pages, sending Origin + CSRF on every write", async () => {
    const r = await run("room");
    expect(r.out).not.toContain(" fail: ");
    expect(r.code).toBe(0);
    for (const want of ["walka200 creates room walk200 with Scout: 201", "walka200 shares walk200 with Beta: 200", "walkb200 accepts: 200",
      "walkb200 shows the room: host Alpha, active", "walkb200 adds Scout: 200", 'Scout answers on walka200: "hello from A"',
      "walkb200 sees Scout's answer", 'Scout (runs on walkb200) answers, seen on walka200: Scout · Beta: "hello from B"']) expect(r.out).toContain(want);
    expect(fakes.flatMap((f) => f.refused)).toEqual([]);
    expect(fakes[0]!.writes).toEqual(["POST /api/rooms", "POST /api/conversations/r1/peers", "POST /api/conversations/r1/messages"]);
    expect(fakes[1]!.writes).toEqual(["POST /api/peers/rooms/pending/7/answer", "POST /api/conversations/m1/mirror/agents", "POST /api/conversations/m1/messages"]);
  });

  it("an agent that never answers is a fail line and exit 1, after the wait", async () => {
    answers = false;
    const r = await run("room");
    expect(r.code).toBe(1);
    expect(r.out).toContain("step 5 fail: Scout answers on walka200: nothing within 1.5s");
    expect(fakes[1]!.writes).not.toContain("POST /api/conversations/m1/messages");
  });

  it("with no active peer it stops before making a room", async () => {
    fakes[0]!.server.removeAllListeners("request");
    fakes[0]!.server.on("request", (req, res) => {
      if (req.url === "/api/peers") return send(res, 200, { peers: [{ id: "p1", name: "Beta", state: "pending" }] });
      handler(fakes[0]!, "A")(req, res).catch((e) => send(res, 500, { error: String(e) }));
    });
    const r = await run("room");
    expect(r.code).toBe(1);
    expect(r.out).toContain("step 5 fail: walka200 has an active peer: none (run link first)");
    expect(fakes[0]!.writes).toEqual([]);
  });
});
