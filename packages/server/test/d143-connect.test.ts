// D143: `orcie connect` end to end against a real server and the in-process cloud: two-step first, the code, the typed y.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../src/adapters/http/server.js";
import { plain, runConnect, type ConnectIo } from "../src/cli/connect-core.js";

let dir = "", srv: RunningServer | undefined, nowMs = 0;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-d143c-")); nowMs = Date.now(); });
afterEach(async () => { await srv?.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true }); });
const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();

async function world(o: { enrolled?: boolean; tty?: boolean; answers?: Array<string | undefined>; approve?: Parameters<NonNullable<RunningServer["testCloudNames"]>["approveConnect"]>[0] | null; enrollCode?: number } = {}) {
  srv = await startServer({ port: 0, dataDir: dir, testLogin: true, clock: { now: () => new Date(nowMs) } });
  const calls: string[] = [], out: string[] = [], questions: string[] = [];
  const answers = [...(o.answers ?? ["alice", "y"])];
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
  it("two-step first, then the name, the code on the screen, the typed y: the owner is linked", async () => {
    const w = await world({ enrolled: false, answers: ["y", "alice", "y"] });
    expect(await runConnect(w.io)).toBe(0);
    expect(w.calls.indexOf("enroll")).toBeGreaterThanOrEqual(0);
    expect(w.calls.indexOf("enroll")).toBeLessThan(w.calls.indexOf("/api/cloud/device/start")); // before the link, as D86 says
    expect(text(w)).toMatch(/\b[BCDFGHJKMNPQRSTVWXZ]{4}-[BCDFGHJKMNPQRSTVWXZ]{4}\b/);
    expect(text(w)).toMatch(/\/link\b/);
    expect(w.questions.some((q) => /Link owner@example\.com as the owner of "alice"\? \[y\/N\]/.test(q))).toBe(true);
    expect(text(w)).toContain("Linked.");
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
  for (const [what, ans] of [["n", "n"], ["an empty line", ""], ["closed stdin", undefined], ["anything but y or yes", "sure"]] as const) {
    it(`${what} at the question: nothing is linked and the registration is deleted at the cloud`, async () => {
      const w = await world({ enrolled: true, answers: ["alice", ans] });
      expect(await runConnect(w.io)).toBe(1);
      expect(text(w)).toContain("Not linked.");
      expect(w.calls).toContain("/api/cloud/device/cancel");
      expect(w.calls).not.toContain("/api/cloud/device/confirm");
      expect(w.names.registered("inst_test")).toBe(false);
      expect((await w.get("/api/session"))["owner"]).toBeUndefined();
    });
  }
  it("no terminal: nothing is called, nothing binds (no flag confirms)", async () => {
    const w = await world({ tty: false });
    expect(await runConnect(w.io, { name: "alice" })).toBe(1);
    expect(w.calls).toEqual([]);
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
  it("what the cloud or token supplies is printed without escape sequences", () => {
    expect(plain("ow\u001b[31mner\u0007@x.org")).toBe("owner@x.org");
    expect(plain("a b")).toBe("ab");
  });
});
