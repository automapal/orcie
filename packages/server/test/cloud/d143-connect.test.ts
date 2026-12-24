// D143: `orcie connect` end to end against a real server and the in-process cloud: two-step first, the code, approval on the page.
// Owner, 2026-12-18 ("why ask this???"): approving on the page is the confirmation, so no second y/N; the line after names the way back.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { plain, RETRY, runConnect, SETTLE_MS, SETTLE_STEP_MS, type ConnectIo } from "../../src/cli/connect-core.js";

let dir = "", srv: RunningServer | undefined, nowMs = 0;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-d143c-")); nowMs = Date.now(); });
afterEach(async () => { await srv?.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true }); });
const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();

async function world(o: { enrolled?: boolean; tty?: boolean; answers?: Array<string | undefined>; approve?: Parameters<NonNullable<RunningServer["testCloudNames"]>["approveConnect"]>[0] | null; enrollCode?: number } = {}) {
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, clock: { now: () => new Date(nowMs) } });
  const calls: string[] = [], out: string[] = [], questions: string[] = [];
  const answers = [...(o.answers ?? ["alice"])];
  let approved = false;
  const qrs: string[] = [];
  const io: ConnectIo = {
    qr: (t) => { qrs.push(t); return "QR"; },
    post: async (path, body) => {
      calls.push(path);
      if (path === "/api/2fa/local-status" && o.enrolled !== undefined) return { status: 200, json: { enrolled: o.enrolled } };
      const res = await fetch(`${srv!.url}${path}`, { method: "POST", headers: { authorization: `Bearer ${token()}`, "content-type": "application/json" }, body: JSON.stringify(body ?? {}) });
      return { status: res.status, json: await res.json().catch(() => undefined) };
    },
    ask: async (q) => { questions.push(q); return answers.shift(); },
    log: (l) => out.push(l),
    sleep: async () => { nowMs += 5000; if (!approved && o.approve !== null) { approved = true; srv!.testCloudNames!.approveConnect(o.approve ?? { sub: "111222333", email: "owner@example.com" }); } },
    now: () => nowMs, tty: o.tty ?? true,
    enroll: async () => { calls.push("enroll"); return o.enrollCode ?? 0; },
  };
  const get = async (path: string) => {
    const l = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify({ as: "owner" }) });
    const cookie = (l.headers.get("set-cookie") ?? "").split(";")[0]!;
    return (await (await fetch(`${srv!.url}${path}`, { headers: { cookie } })).json()) as Record<string, any>;
  };
  return { io, calls, out, questions, qrs, get, names: srv.testCloudNames! };
}
const text = (w: { out: string[] }) => w.out.join("\n");

describe("orcie connect", () => {
  it("two-step first, then the name, the code on the screen, approval on the page: the owner is linked with no second question", async () => {
    const w = await world({ enrolled: false, answers: ["y", "alice"] });
    expect(await runConnect(w.io)).toBe(0);
    expect(w.calls.indexOf("enroll")).toBeGreaterThanOrEqual(0);
    expect(w.calls.indexOf("enroll")).toBeLessThan(w.calls.indexOf("/api/cloud/device/start")); // before the link, as D86 says
    expect(text(w)).toMatch(/\b[BCDFGHJKMNPQRSTVWXZ]{4}-[BCDFGHJKMNPQRSTVWXZ]{4}\b/);
    expect(text(w)).toMatch(/\/link\b/);
    expect(w.questions.some((q) => /Link .* as the owner/.test(q))).toBe(false);
    expect(w.questions).toHaveLength(2); // the two-step offer and the name, nothing after the approval
    expect(w.calls).toContain("/api/cloud/device/confirm");
    expect(w.out).toContain('\nLinked to owner@example.com as owner of "alice". Wrong account? Run sudo orcie disconnect.');
    expect((await w.get("/api/session"))["owner"]).toEqual({ email: "owner@example.com" });
  });
  it("two-step already set up: it is not asked again", async () => {
    const w = await world({ enrolled: true });
    expect(await runConnect(w.io)).toBe(0);
    expect(w.calls).not.toContain("enroll");
  });
  it("the code is not in any link or QR: the page address is plain", async () => {
    const w = await world({ enrolled: true });
    await runConnect(w.io);
    // The QR encodes exactly the plain /link address: no code, no flow token, no query.
    expect(w.qrs).toHaveLength(1);
    expect(w.qrs[0]).toMatch(/^https:\/\/[^?#]+\/link$/);
    expect(w.qrs[0]).not.toMatch(/[BCDFGHJKMNPQRSTVWXZ]{4}-?[BCDFGHJKMNPQRSTVWXZ]{4}/);
    const code = /\b([BCDFGHJKMNPQRSTVWXZ]{4}-[BCDFGHJKMNPQRSTVWXZ]{4})\b/.exec(text(w))![1]!;
    for (const l of w.out) if (/https?:\/\//.test(l)) expect(l).not.toContain(code);
  });
  it("no terminal: with --name it links too, since the owner approved on the page; two-step is skipped, not asked", async () => {
    const w = await world({ tty: false, enrolled: false, answers: [] });
    expect(await runConnect(w.io, { name: "alice" })).toBe(0);
    expect(w.calls).not.toContain("enroll");
    expect(text(w)).toContain('Linked to owner@example.com as owner of "alice".');
    expect((await w.get("/api/session"))["owner"]).toEqual({ email: "owner@example.com" });
  });
  it("no terminal and no --name: nothing is started", async () => {
    const w = await world({ tty: false, enrolled: true, answers: [] });
    expect(await runConnect(w.io)).toBe(1);
    expect(text(w)).toContain("No name given");
    expect(w.calls).not.toContain("/api/cloud/device/start");
  });
  it("`orcie disconnect` (POST /api/cloud/device/disconnect, service token) undoes a link to the wrong account; then connect works again", async () => {
    const w = await world({ enrolled: true });
    expect(await runConnect(w.io)).toBe(0);
    expect(w.names.registered("inst_test")).toBe(true);
    const call = (auth: boolean) => fetch(`${srv!.url}/api/cloud/device/disconnect`, { method: "POST", headers: auth ? { authorization: `Bearer ${token()}` } : {} });
    expect((await call(false)).status).toBe(401);
    const r = await call(true);
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ disconnected: true, cloud: "deleted" });
    expect(w.names.registered("inst_test")).toBe(false);
    expect((await w.get("/api/cloud"))["instanceId"]).toBeUndefined();
    // A second time: nothing is linked.
    const again = await call(true);
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ code: "not_registered" });
  });
  it("two-step that is not finished stops before any link is started", async () => {
    const w = await world({ enrolled: false, enrollCode: 1, answers: ["y", "alice", "y"] });
    expect(await runConnect(w.io)).toBe(1);
    expect(w.calls).not.toContain("/api/cloud/device/start");
  });
  for (const ans of ["n", "", "maybe"]) it(`two-step is offered, not forced: ${JSON.stringify(ans)} skips it and the link still goes ahead (#142)`, async () => {
    const w = await world({ enrolled: false, answers: [ans, "alice", "y"] });
    expect(await runConnect(w.io)).toBe(0);
    expect(w.calls).not.toContain("enroll");
    expect(w.questions[0]).toMatch(/Set up two-step sign-in now\?.*\[y\/N\]/);
    expect(text(w)).toMatch(/Settings/);
    expect(text(w)).toMatch(/account alone/);
    expect(text(w)).toMatch(/Passwords and admin actions .* need two-step sign-in/);
    expect(existsSync(join(dir, "twofa-skipped"))).toBe(true); // the confirm carried the skip
  });
  it("a taken name is refused right after it is typed, before any code: asks again, then goes on with the free one (#name-check)", async () => {
    const w = await world({ enrolled: true, answers: ["bob", "alice", "y"] });
    w.names.take("bob");
    expect(await runConnect(w.io)).toBe(0);
    expect(text(w)).toContain("bob is taken; pick another.");
    expect(w.calls.filter((c) => c === "/api/cloud/device/start").length).toBe(1);
    expect(w.calls.indexOf("/api/cloud/device/name-check")).toBeLessThan(w.calls.indexOf("/api/cloud/device/start"));
    expect(w.questions.filter((q) => q.startsWith("Pick a name")).length).toBe(2);
  });
  it("a --name that is taken asks for another instead of spending a code", async () => {
    const w = await world({ enrolled: true, answers: ["alice", "y"] });
    w.names.take("bob");
    expect(await runConnect(w.io, { name: "bob" })).toBe(0);
    expect(text(w)).toContain("bob is taken; pick another.");
  });
  it("when the check can't be answered the flow goes on: approval at the cloud decides", async () => {
    const w = await world({ enrolled: true });
    const post = w.io.post;
    w.io.post = async (path, body) => path === "/api/cloud/device/name-check" ? { status: 502, json: undefined } : post(path, body);
    expect(await runConnect(w.io)).toBe(0);
    expect(w.calls).toContain("/api/cloud/device/start");
  });
  it("a code nobody approves in 10 minutes ends with nothing linked", async () => {
    const w = await world({ enrolled: true, approve: null });
    expect(await runConnect(w.io)).toBe(1);
    expect(text(w)).toContain("The code ran out");
    expect(w.names.registered("inst_test")).toBe(false);
    expect((await w.get("/api/session"))["owner"]).toBeUndefined();
  });
  it("#180: run by `setup --server` (fromSetup) the code running out says why with no retry clause: setup says `sudo orcie connect` once, at the end", async () => {
    const w = await world({ enrolled: true, approve: null });
    expect(await runConnect(w.io, { fromSetup: true })).toBe(1);
    expect(w.out.at(-1)).toMatch(/^The code ran out\b.*\.$/);
    expect(text(w)).not.toMatch(/orcie connect/);
  });
  it("#180: every retry clause is cut cleanly, and only under fromSetup", () => {
    const cut = (l: string) => l.replace(RETRY, "");
    expect(cut("The code ran out. Nothing was linked. Run `orcie connect` again.")).toBe("The code ran out. Nothing was linked.");
    expect(cut("The code ran out (10 minutes). Run `orcie connect` again.")).toBe("The code ran out (10 minutes).");
    expect(cut("That name was taken first. Run `orcie connect` again and pick another.")).toBe("That name was taken first.");
    expect(cut("\nTwo-step sign-in was not set up. Nothing is linked yet; run `orcie connect` again.")).toBe("\nTwo-step sign-in was not set up. Nothing is linked yet.");
    expect(cut("The cloud can't be reached. Check the network and run `orcie connect` again; this Orcie works on your home network meanwhile.")).toBe("The cloud can't be reached; this Orcie works on your home network meanwhile.");
    expect(cut("Too many tries; wait a minute and run `orcie connect` again.")).toBe("Too many tries.");
  });
  it("a refused token says why and links nothing", async () => {
    const w = await world({ enrolled: true, approve: { sub: "9", email: "e@example.com", verified: false } });
    expect(await runConnect(w.io)).toBe(1);
    expect(text(w)).toContain("isn't verified");
    expect(w.names.registered("inst_test")).toBe(false);
  });
  it("a bad name asks again; --name with a bad name stops", async () => {
    const w = await world({ enrolled: true, answers: ["No_Way", "alice", "y"] });
    expect(await runConnect(w.io)).toBe(0);
    expect(text(w)).toContain("3 to 32 characters");
    const w2 = await world({ enrolled: true });
    expect(await runConnect(w2.io, { name: "No_Way" })).toBe(1);
  });
  // #1189 [automapal-orcie-be-3]: `setup --server` ran `wait` (health, no token), then connect got 401 from local-status: the server had
  // started again and written a new service-token. The first call now keeps trying for a short while, with the token read again.
  it("#1189: a server that restarted (new service-token) after `wait` does not end in 'refused': the link still goes ahead", async () => {
    const w = await world({ enrolled: true });
    const stale = token();
    await srv!.stop();
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, clock: { now: () => new Date(nowMs) } }); // a new token at start
    expect(token()).not.toBe(stale);
    let first = true, settles = 0;
    const io: ConnectIo = {
      ...w.io,
      post: async (path, body) => {
        if (!first) return w.io.post(path, body);
        first = false; // what connect read before the restart: a real 401 from the new server
        const res = await fetch(`${srv!.url}${path}`, { method: "POST", headers: { authorization: `Bearer ${stale}` } });
        expect(res.status).toBe(401);
        return { status: res.status, json: undefined };
      },
      sleep: async (ms) => { if (ms === SETTLE_STEP_MS) { settles++; nowMs += ms; return; } return w.io.sleep(ms); },
    };
    expect(await runConnect(io, { fromSetup: true, name: "alice" })).toBe(0);
    expect(settles).toBe(1);
    expect(text(w)).not.toContain("refused");
    expect(w.calls).toContain("/api/cloud/device/confirm");
    expect((await w.get("/api/session"))["owner"]).toEqual({ email: "owner@example.com" });
  });
  it("#1189: no answer at first (the unit still starting) is waited out the same way", async () => {
    const w = await world({ enrolled: true });
    let tries = 0;
    const io: ConnectIo = {
      ...w.io,
      post: async (path, body) => { if (tries++ < 2) throw new Error("ECONNREFUSED"); return w.io.post(path, body); },
      sleep: async (ms) => { if (ms === SETTLE_STEP_MS) { nowMs += ms; return; } return w.io.sleep(ms); },
    };
    expect(await runConnect(io, { name: "alice" })).toBe(0);
    expect(tries).toBeGreaterThan(2);
  });
  it("#1189: a token that stays wrong still says 'refused' (after the settle time) and starts nothing", async () => {
    const w = await world({ enrolled: true });
    const start = nowMs;
    const io: ConnectIo = {
      ...w.io,
      post: async (path) => { w.calls.push(path); return { status: 401, json: { error: "unauthorized" } }; },
      sleep: async (ms) => { nowMs += ms; },
    };
    expect(await runConnect(io, { name: "alice" })).toBe(1);
    expect(text(w)).toContain("The server refused (401).");
    expect(nowMs - start).toBeGreaterThanOrEqual(SETTLE_MS);
    expect(nowMs - start).toBeLessThan(SETTLE_MS + 2 * SETTLE_STEP_MS);
    expect(w.calls.every((c) => c === "/api/2fa/local-status")).toBe(true);
  });
  it("what the cloud or token supplies is printed without escape sequences", () => {
    expect(plain("ow\u001b[31mner\u0007@x.org")).toBe("owner@x.org");
    expect(plain("a b")).toBe("ab");
  });
});
