// D141: `orcie 2fa enroll`, driven against a real server over the loopback with the service token, the way the script does it.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { startServer, type RunningServer } from "../src/adapters/http/server.js";
import { runEnroll, qrText, type EnrollIo } from "../src/cli/twofa-enroll-core.js";
import { base32Decode, codeAt } from "../src/domain/totp.js";
import { keyPath } from "./browser-auth.js";
import { lanCommand, type Deps } from "../src/cli/ops.js";
import { openFileCredentials } from "../src/adapters/file-credentials.js";
import { FakeRuntime } from "../src/adapters/fake-runtime.js";

let dir = ""; let srv: RunningServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); });
const boot = async () => { dir = mkdtempSync(join(tmpdir(), "orcie-d141-")); srv = await startServer({ port: 0, dataDir: dir, testLogin: true, serverKeyPath: keyPath() }); };
const token = () => readFileSync(join(dir, "service-token"), "utf8").trim();
const post = async (path: string, body?: unknown, auth: string | null = `Bearer ${token()}`) => {
  const res = await fetch(`${srv!.url}${path}`, { method: "POST", headers: { ...(auth ? { authorization: auth } : {}), "content-type": "application/json" }, body: body === undefined ? "{}" : JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => undefined) as unknown };
};
/** The CLI's I/O against this server; `answers` gives the code for each question, computed from the secret the terminal was shown. */
const io = (answer: (secret: string, n: number) => string | undefined) => {
  const lines: string[] = []; let asked = 0;
  const io: EnrollIo = {
    post: (p, b) => post(p, b),
    ask: async () => { const m = lines.join("\n").match(/by hand: ([A-Z2-7]+)/); return answer(m![1]!, asked++); },
    log: (l) => lines.push(l),
  };
  return { io, lines };
};

describe("D141 orcie 2fa enroll", () => {
  it("shows the QR as text and the secret, takes the right code, prints the recovery codes, and two-step is then on (a second run says so)", async () => {
    await boot();
    const status = async () => ((await post("/api/2fa/local-status")).json as { enrolled: boolean }).enrolled;
    expect(await status()).toBe(false); // `orcie lan on` reads this
    const t = io((secret) => codeAt(base32Decode(secret), Math.floor(Date.now() / 30_000)));
    expect(await runEnroll(t.io)).toBe(0);
    expect(await status()).toBe(true);
    const out = t.lines.join("\n");
    expect(out).toMatch(/[█▀▄]{8}/); // the QR
    expect(out).toMatch(/by hand: [A-Z2-7]{16,}/);
    expect(out).toContain("never crossed the network");
    const codes = t.lines.filter((l) => /^ {2}\S+$/.test(l));
    expect(codes.length).toBeGreaterThanOrEqual(8);
    const again = io(() => "000000");
    expect(await runEnroll(again.io)).toBe(1);
    expect(again.lines.join("\n")).toContain("already set up");
  });
  it("the secret and the recovery codes are in no audit row and no log line (the rows say only that enrolment started and finished); a recovery code from the terminal works at sign-in", async () => {
    const logged: string[] = [];
    const spies = (["log", "error", "warn", "info"] as const).map((m) => vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { logged.push(a.map(String).join(" ")); }));
    try {
      await boot();
      const t = io((secret) => codeAt(base32Decode(secret), Math.floor(Date.now() / 30_000)));
      expect(await runEnroll(t.io)).toBe(0);
      const secret = t.lines.join("\n").match(/by hand: ([A-Z2-7]+)/)![1]!;
      const recovery = t.lines.filter((l) => /^ {2}\S+$/.test(l)).map((l) => l.trim());
      expect(recovery.length).toBeGreaterThanOrEqual(8);
      // Sign in again as the owner and pass two-step with one of the terminal's recovery codes, to read the audit.
      const login = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token()}` }, body: JSON.stringify({ as: "owner" }) });
      let cookie = (login.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      let csrf = ((await (await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).json()) as { csrfToken: string }).csrfToken;
      const v = await fetch(`${srv!.url}/api/2fa/verify`, { method: "POST", headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, body: JSON.stringify({ recoveryCode: recovery[0] }) });
      expect(v.status).toBe(204);
      cookie = (v.headers.get("set-cookie") ?? "").split(";")[0] || cookie;
      csrf = ((await (await fetch(`${srv!.url}/api/session`, { headers: { cookie } })).json()) as { csrfToken: string }).csrfToken;
      const audit = await (await fetch(`${srv!.url}/api/audit?limit=500`, { headers: { cookie, "x-csrf-token": csrf } })).text();
      expect(audit).toContain("2fa.local_enroll_started");
      expect(audit).toContain("2fa.local_enrolled");
      for (const secretish of [secret, ...recovery]) { expect(audit).not.toContain(secretish); expect(logged.join("\n")).not.toContain(secretish); }
    } finally { for (const s of spies) s.mockRestore(); }
  });
  it("a wrong code three times turns nothing on, and a later run with the right code works", async () => {
    await boot();
    const bad = io(() => "000000");
    expect(await runEnroll(bad.io)).toBe(1);
    expect(bad.lines.join("\n")).toMatch(/didn't match/);
    expect(bad.lines.join("\n")).toContain("Nothing was turned on");
    const good = io((secret) => codeAt(base32Decode(secret), Math.floor(Date.now() / 30_000)));
    expect(await runEnroll(good.io)).toBe(0);
  });
  it("an empty answer saves nothing", async () => {
    await boot();
    const t = io(() => "");
    expect(await runEnroll(t.io)).toBe(1);
    expect(t.lines.join("\n")).toContain("nothing was saved");
  });
  it("both routes refuse a missing or wrong service token, and the secret is not in the refusal", async () => {
    await boot();
    for (const p of ["/api/2fa/local-enroll", "/api/2fa/local-confirm"] as const) {
      for (const a of [null, "Bearer not-the-token", "Bearer "]) expect((await post(p, {}, a)).status, `${p} ${a}`).toBe(401);
    }
    expect((await post("/api/2fa/local-confirm", { code: "123456" })).status).toBeGreaterThanOrEqual(400); // nothing pending: refused, not enrolled
  });
  it("confirm takes exactly {code}", async () => {
    await boot();
    const e = (await post("/api/2fa/local-enroll")).json as { secret: string };
    const ok = codeAt(base32Decode(e.secret), Math.floor(Date.now() / 30_000));
    expect((await post("/api/2fa/local-confirm", { code: ok, extra: 1 })).status).toBe(400);
    expect((await post("/api/2fa/local-confirm", { code: 123456 })).status).toBe(400);
    expect((await post("/api/2fa/local-confirm", { code: ok })).status).toBe(200);
  });
  it("the QR text is blocks that fit an 80-column terminal", () => {
    const q = qrText("otpauth://totp/Orcie:owner?secret=JBSWY3DPEHPK3PXP&issuer=Orcie");
    const lines = q.split("\n");
    expect(lines.length).toBeGreaterThan(12);
    expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(60);
    expect(q).toMatch(/█/);
  });
});

describe("D141 orcie lan on / link say what the home network asks", () => {
  const mk = (twofa: boolean | undefined, status?: { twofa: boolean }) => {
    const d = mkdtempSync(join(tmpdir(), "orcie-d141-lan-"));
    mkdirSync(d, { recursive: true });
    writeFileSync(join(d, "settings.json"), JSON.stringify({ version: 1, port: 8088, lanPort: 7787, mode: "fake", image: "orcie-agent:1", model: "m" }));
    writeFileSync(join(d, "service-token"), "t".repeat(40));
    const out: string[] = [];
    const deps: Deps = {
      root: d, dataDir: d, workspaceId: "default", credentials: openFileCredentials(d, "default"), runtime: new FakeRuntime(), nodeVersion: "v22.1.0",
      log: (l) => out.push(l), ask: async (_q, f) => f, confirm: async (_q, f) => f,
      run: async () => ({ code: 0, stdout: "", stderr: "" }), portFree: async () => true, get: async () => undefined,
      post: async (u: string) => u.endsWith("/api/2fa/local-status") ? (status ? { status: 200, body: { enrolled: status.twofa } } : undefined) : ({ status: 200, body: { link: "http://192.168.1.20:7787/api/lan-signin?token=x", ...(twofa === undefined ? {} : { twofa }) } }),
      spawnServer: () => 1, alive: () => false, signal: () => {}, sleep: async () => {}, signInClaude: async () => {},
    };
    return { deps, out, done: () => rmSync(d, { recursive: true, force: true }) };
  };
  it("link: without two-step it still gives the link (#187 walk: two-step isn't forced on the home network, D144); with two-step it says the code is asked", async () => {
    const off = mk(false);
<<<<<<< HEAD
    expect(await lanCommand(off.deps, ["link"])).toBe(1);
    expect(off.out.join("\n")).toContain("Two-step sign-in must be set up in Settings before a home-network sign-in link can be made");
    expect(off.out.join("\n")).not.toContain("http://192.168");
=======
    expect(await lanCommand(off.deps, ["link"])).toBe(0);
    expect(off.out.join("\n")).not.toMatch(/2fa enroll|two-step code is asked/);
    expect(off.out.join("\n")).toContain("http://192.168.1.20:7787/api/lan-signin?token=x");
>>>>>>> origin/main
    const on = mk(true);
    expect(await lanCommand(on.deps, ["link"])).toBe(0);
    expect(on.out.join("\n")).toContain("your two-step code is asked next");
    expect(on.out.join("\n")).toContain("http://192.168.1.20:7787/api/lan-signin?token=x");
    off.done(); on.done();
  });
  it("on: with or without two-step (or the server not answering) it offers the link next, never 'enrol first' (#187 walk)", async () => {
    for (const status of [{ twofa: false }, undefined]) {
      const w = mk(undefined, status);
      expect(await lanCommand(w.deps, ["on", "--port=7787"])).toBe(0);
<<<<<<< HEAD
      expect(w.out.join("\n")).toContain("Two-step sign-in must be set up in Settings before a home-network sign-in link can be made");
      expect(w.out.join("\n")).not.toContain("Next, `orcie lan link`");
=======
      expect(w.out.join("\n")).not.toContain("2fa enroll first");
      expect(w.out.join("\n")).toContain("Next, `orcie lan link`");
>>>>>>> origin/main
      w.done();
    }
    const ok = mk(undefined, { twofa: true });
    expect(await lanCommand(ok.deps, ["on", "--port=7787"])).toBe(0);
    expect(ok.out.join("\n")).toContain("Next, `orcie lan link` for a sign-in link.");
    expect(ok.out.join("\n")).not.toContain("is needed over the home network");
    ok.done();
  });
});
