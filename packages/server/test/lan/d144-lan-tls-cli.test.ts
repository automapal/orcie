// D144: what `orcie lan link|status` and the setup wait (`ensureLanTls`) say about the home network's HTTPS name. Author: automapal-backend-dev-2.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ensureLanTls, lanCommand, type Deps } from "../../src/cli/ops.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";
import { NO_LAN_INTERFACE } from "../../src/domain/lan-net.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
type Tls = { on: boolean; https: boolean; port?: number; tls: { state: string; name?: string; readyBy?: number; error?: string; notAfter?: string } };
const mk = (tls: () => Tls, link?: { link: string; twofa: boolean; https?: boolean }) => {
  const d = mkdtempSync(join(tmpdir(), "orcie-d144cli-")); dirs.push(d); mkdirSync(d, { recursive: true });
  writeFileSync(join(d, "settings.json"), JSON.stringify({ version: 1, port: 8088, lanPort: 7787, mode: "fake", image: "orcie-agent:1", model: "m" }));
  writeFileSync(join(d, "service-token"), "t".repeat(40));
  const out: string[] = []; let polls = 0, sleeps = 0;
  const deps: Deps = {
    root: d, dataDir: d, workspaceId: "default", credentials: openFileCredentials(d, "default"), runtime: new FakeRuntime(), nodeVersion: "v22.1.0",
    log: (l) => out.push(l), ask: async (_q, f) => f, confirm: async (_q, f) => f,
    run: async () => ({ code: 0, stdout: "", stderr: "" }), portFree: async () => true, get: async () => undefined,
    post: async (u: string) => u.includes("lan-tls=1") ? (polls++, { status: 200, body: tls() }) : u.includes("lan=1") && link ? { status: 200, body: link } : { status: 200, body: {} },
    spawnServer: () => 1, alive: () => false, signal: () => {}, sleep: async () => { sleeps++; }, signInClaude: async () => {},
  };
  return { deps, out, polls: () => polls, sleeps: () => sleeps };
};

describe("D144 setup waits for the HTTPS name", () => {
  it("ready: says so with the https address and stops at once", async () => {
    const w = mk(() => ({ on: true, https: true, port: 7787, tls: { state: "active", name: "h4k2xq.lan.orcie.automapal.com" } }));
    expect(await ensureLanTls(w.deps)).toBe(true);
    expect(w.out.join("\n")).toContain("HTTPS is ready on the home network: https://h4k2xq.lan.orcie.automapal.com:7787"); expect(w.polls()).toBe(1);
  });
  it("queued: says it is queued with the ready-by time and that the http link works meanwhile", async () => {
    const w = mk(() => ({ on: true, https: false, tls: { state: "queued", readyBy: Date.parse("2026-12-25T08:30:00Z") / 1000 } }));
    expect(await ensureLanTls(w.deps)).toBe(false);
    expect(w.out.join("\n")).toBe("Your HTTPS name is queued; it's ready by 2026-12-25 08:30 UTC; the http link works meanwhile.");
  });
  it("ordering for longer than the wait: says so, doesn't fail, and polled several times", async () => {
    const w = mk(() => ({ on: true, https: false, tls: { state: "ordering" } }));
    expect(await ensureLanTls(w.deps, { timeoutS: 9 })).toBe(false);
    expect(w.out.join("\n")).toContain("isn't ready yet; the http link works meanwhile"); expect(w.polls()).toBeGreaterThan(2); expect(w.sleeps()).toBeGreaterThan(2);
  });
  it("the certificate is in but the listener never serves it: setup waits only as long as the limit, then says so (never hangs)", async () => {
    const w = mk(() => ({ on: true, https: false, tls: { state: "active", name: "x.lan.orcie.automapal.com" } }));
    expect(await ensureLanTls(w.deps, { timeoutS: 9 })).toBe(false);
    expect(w.out.join("\n")).toContain("isn't ready yet; the http link works meanwhile"); expect(w.polls()).toBeLessThan(10);
  });
  it("an error, an unlinked server and the certificate being in but not yet served each say the right thing", async () => {
    const e = mk(() => ({ on: true, https: false, tls: { state: "error", error: "no_lan_address" } }));
    expect(await ensureLanTls(e.deps)).toBe(false); expect(e.out.join("\n")).toContain("isn't ready (no_lan_address)");
    const n = mk(() => ({ on: true, https: false, tls: { state: "none" } }));
    expect(await ensureLanTls(n.deps, { timeoutS: 9 })).toBe(false); expect(n.out.join("\n")).toContain("needs this server linked to the Automapal cloud");
    expect(n.polls()).toBeGreaterThan(1); // it kept looking for the wait first: the name is still being claimed right after a link
    // Not linked at all: said at once, no wait.
    const u = mk(() => ({ on: true, https: false, linked: false, tls: { state: "none" } }));
    expect(await ensureLanTls(u.deps)).toBe(false); expect(u.polls()).toBe(1); expect(u.out.join("\n")).toContain("needs this server linked");
    // #180: setup's `lan on --wait` leaves that line to setup, which says it once after the link.
    const q = mk(() => ({ on: true, https: false, linked: false, tls: { state: "none" } }));
    expect(await ensureLanTls(q.deps, { quietUnlinked: true })).toBe(false); expect(q.out.join("\n")).not.toMatch(/orcie connect/);
    // Linked but "none" (the name is still being claimed): it waits.
    const k2 = mk(() => ({ on: true, https: false, linked: true, tls: { state: "none" } }));
    expect(await ensureLanTls(k2.deps, { timeoutS: 6 })).toBe(false); expect(k2.polls()).toBeGreaterThan(1);
    // QA-2 [automapal-orcie-be]: and when the wait ends it is not told to link (it is linked), nor left silent under quietUnlinked.
    expect(k2.out.join("\n")).not.toMatch(/needs this server linked|orcie connect/); expect(k2.out.join("\n")).toContain("isn't ready yet");
    const k3 = mk(() => ({ on: true, https: false, linked: true, tls: { state: "none" } }));
    expect(await ensureLanTls(k3.deps, { timeoutS: 3, quietUnlinked: true })).toBe(false); expect(k3.out.join("\n")).toContain("isn't ready yet");
    // Right after a link the server answers "none" for a few seconds, then the order starts and HTTPS comes up.
    let j = 0; const l = mk(() => (++j < 3 ? { on: true, https: false, tls: { state: "none" } } : { on: true, https: true, port: 7787, tls: { state: "active", name: "x.lan.orcie.automapal.com" } }));
    expect(await ensureLanTls(l.deps)).toBe(true); expect(l.polls()).toBe(3);
    let k = 0; const a = mk(() => (++k < 3 ? { on: true, https: false, tls: { state: "active" } } : { on: true, https: true, port: 7787, tls: { state: "active", name: "x.lan.orcie.automapal.com" } }));
    expect(await ensureLanTls(a.deps)).toBe(true); expect(a.polls()).toBe(3);
  });
});

describe("D144 orcie lan link and status", () => {
  it("link: an https link is given without two-step (not forced there), says it is encrypted and doesn't say a code is asked; an http link is given too (#187 walk: two-step isn't forced on the home network, D144), and --url prints only the link", async () => {
    const s = mk(() => ({ on: true, https: true, tls: { state: "active" } }), { link: "https://h4k2xq.lan.orcie.automapal.com:7787/api/lan-signin?token=x", twofa: false, https: true });
    expect(await lanCommand(s.deps, ["link"])).toBe(0);
    expect(s.out.join("\n")).toContain("encrypted"); expect(s.out.join("\n")).not.toContain("two-step code is asked"); expect(s.out.join("\n")).toContain("https://h4k2xq.lan.orcie.automapal.com:7787/api/lan-signin?token=x");
    const p = mk(() => ({ on: true, https: false, tls: { state: "none" } }), { link: "http://192.168.1.20:7787/api/lan-signin?token=x", twofa: false, https: false });
    expect(await lanCommand(p.deps, ["link"])).toBe(0); expect(p.out.join("\n")).toContain("http://192.168.1.20:7787/api/lan-signin?token=x");
    expect(p.out.join("\n")).toContain("plain http"); expect(p.out.join("\n")).not.toMatch(/2fa enroll|two-step code is asked/);
    const u = mk(() => ({ on: true, https: false, tls: { state: "none" } }), { link: "http://192.168.1.20:7787/api/lan-signin?token=x", twofa: false, https: false });
    expect(await lanCommand(u.deps, ["link", "--url"])).toBe(0); expect(u.out).toEqual(["http://192.168.1.20:7787/api/lan-signin?token=x"]);
  });
  it("#187: a /32-only box (no LAN interface) prints no LAN link, says why; linked, --url gives the cloud address and exit 2", async () => {
    const no = (cloud?: string) => { const s = mk(() => ({ on: true, https: false, tls: { state: "none" } })); s.deps = { ...s.deps, post: async (u: string) => u.includes("lan=1") ? { status: 409, body: { error: "x", code: "no_lan_interface", ...(cloud ? { cloud } : {}) } } : { status: 200, body: {} } }; return s; };
    const a = no();
    expect(await lanCommand(a.deps, ["link", "--url"])).toBe(1);
    expect(a.out.join("\n")).toContain(NO_LAN_INTERFACE); expect(a.out.join("\n")).toContain("sudo orcie signin"); expect(a.out.join("\n")).not.toMatch(/https?:\/\//);
    const b = no("https://alice.orcie.automapal.com");
    expect(await lanCommand(b.deps, ["link", "--url"])).toBe(2);
    expect(b.out.at(-1)).toBe("https://alice.orcie.automapal.com");
    const c = no("https://alice.orcie.automapal.com");
    expect(await lanCommand(c.deps, ["link"])).toBe(1); expect(c.out.join("\n")).toContain("Open Orcie at https://alice.orcie.automapal.com instead");
  });
  it("status: shows the HTTPS address and certificate end, or why not", async () => {
    const a = mk(() => ({ on: true, https: true, port: 7787, tls: { state: "active", name: "h4k2xq.lan.orcie.automapal.com", notAfter: "2027-03-01T00:00:00.000Z" } }));
    expect(await lanCommand(a.deps, ["status"])).toBe(0); expect(a.out.join("\n")).toContain("HTTPS: on, https://h4k2xq.lan.orcie.automapal.com:7787 (certificate until 2027-03-01");
    const q = mk(() => ({ on: true, https: false, tls: { state: "queued" } }));
    await lanCommand(q.deps, ["status"]); expect(q.out.join("\n")).toContain("HTTPS: your name is queued");
    const n = mk(() => ({ on: true, https: false, tls: { state: "none" } }));
    await lanCommand(n.deps, ["status"]); expect(n.out.join("\n")).toContain("HTTPS: not yet (link this server with `sudo orcie connect` first)");
  });
});

describe("D144 orcie lan on --wait", () => {
  it("waits for the HTTPS name and, when it is ready, points at the encrypted link and skips the two-step line; without --wait it doesn't ask", async () => {
    const ready = mk(() => ({ on: true, https: true, port: 7787, tls: { state: "active", name: "x.lan.orcie.automapal.com" } }));
    expect(await lanCommand(ready.deps, ["on", "--wait"])).toBe(0);
    const t = ready.out.join("\n");
    expect(t).toContain("HTTPS is ready on the home network: https://x.lan.orcie.automapal.com:7787"); expect(t).toContain("encrypted sign-in link"); expect(t).not.toContain("Two-step sign-in is needed");
    const plain = mk(() => ({ on: true, https: true, port: 7787, tls: { state: "active", name: "x.lan.orcie.automapal.com" } }));
    await lanCommand(plain.deps, ["on"]); expect(plain.polls()).toBe(0);
  });
  it("not ready: --wait says why and leaves the two-step line to the `lan link` setup runs next (#180: said once); exit 0", async () => {
    const q = mk(() => ({ on: true, https: false, tls: { state: "queued", readyBy: Date.parse("2026-12-25T08:30:00Z") / 1000 } }));
    expect(await lanCommand(q.deps, ["on", "--wait"])).toBe(0);
    expect(q.out.join("\n")).toContain("Your HTTPS name is queued; it's ready by 2026-12-25 08:30 UTC"); expect(q.out.join("\n")).not.toContain("Two-step sign-in is needed");
    const plain = mk(() => ({ on: true, https: false, tls: { state: "queued" } }));
    expect(await lanCommand(plain.deps, ["on"])).toBe(0); // by hand, without --wait: the link is next, two-step isn't forced (#187)
    expect(plain.out.join("\n")).toContain("Next, `orcie lan link` for a sign-in link."); expect(plain.out.join("\n")).not.toContain("Two-step sign-in is needed");
  });
  it("#187 walk on 0.1.150: on a point-to-point box nothing opens, so `lan on` says none of the http or HTTPS lines and doesn't wait", async () => {
    const w = mk(() => ({ on: true, https: false, tls: { state: "none" } }));
    const post = w.deps.post;
    w.deps = { ...w.deps, post: async (u, h, b) => u.endsWith("/api/listeners") ? { status: 200, body: { lan: { on: true, port: 7787, noLanInterface: true } } } : post(u, h, b) };
    expect(await lanCommand(w.deps, ["on", "--wait"])).toBe(0);
    expect(w.out).toEqual(["Home-network access is saved on port 7787, but nothing is open on it: this machine has no home-network interface."]);
    expect(w.polls()).toBe(0);
    const h = mk(() => ({ on: true, https: false, tls: { state: "none" } }));
    h.deps = { ...h.deps, post: async (u: string) => u.endsWith("/api/listeners") ? { status: 200, body: { lan: { on: true, port: 7787, noLanInterface: true } } } : { status: 200, body: {} } };
    expect(await lanCommand(h.deps, ["on"])).toBe(0);
    expect(h.out.join("\n")).not.toMatch(/set on port|Applied now|plain http|works meanwhile/); expect(h.out.at(-1)).toContain("`orcie lan link` says how");
    // A normal box still says it opened it.
    const n = mk(() => ({ on: true, https: false, tls: { state: "queued" } }));
    await lanCommand(n.deps, ["on"]); expect(n.out[0]).toBe("Home-network access set on port 7787.");
  });
});
