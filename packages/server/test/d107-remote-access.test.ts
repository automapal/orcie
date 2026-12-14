// D107 web part (Author: automapal-frontend-dev): GET /api/remote-access/tailscale for Settings → Remote access. Read-only: the
// tailnet name, the listener's port and whether `tailscale serve` still points at it. The server runs `tailscale serve status
// --json` with fixed arguments, no shell and no sudo, one run at a time, 5 s timeout, 30 s cache; anything failing is "unknown",
// and "other" carries no detail (backend on the D107 web part).
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../src/adapters/http/server.js";
import { createServeStatus, readServeConfig, serverTailscaleBin } from "../src/adapters/tailscale-serve.js";
import { base32Decode, codeAt } from "../src/domain/totp.js";

const NAME = "mac.tail1234.ts.net";
const ours = (port: number) => JSON.stringify({ TCP: { "443": { HTTPS: true } }, Web: { [`${NAME}:443`]: { Handlers: { "/": { Proxy: `http://127.0.0.1:${port}` } } } } });
let dir: string, keyDir: string, srv: RunningServer | undefined;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-tsra-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-tsrakey-")); });
afterEach(async () => { await srv?.stop(); srv = undefined; rmSync(dir, { recursive: true, force: true }); rmSync(keyDir, { recursive: true, force: true }); });

describe("D107: the server's serve status", () => {
  it("one run for concurrent asks, kept 30 s, then asked again", async () => {
    let t = 0, runs = 0;
    let release!: (v: string) => void;
    const s = createServeStatus({ now: () => t, bin: () => "/usr/bin/tailscale", read: () => { runs++; return new Promise<string>((ok) => { release = ok; }); } });
    const a = s(NAME, 8091), b = s(NAME, 8091);
    release(ours(8091));
    expect(await a).toBe("ours");
    expect(await b).toBe("ours");
    expect(runs).toBe(1);
    t = 29_000; expect(await s(NAME, 8091)).toBe("ours"); expect(runs).toBe(1);
    t = 30_000; const c = s(NAME, 8091); release("{}"); expect(await c).toBe("none"); expect(runs).toBe(2);
  });
  it("funnel, something else (no detail), and every failure is unknown", async () => {
    const at = (out: string | undefined, bin: string | undefined = "/usr/bin/tailscale") => createServeStatus({ now: () => 0, bin: () => bin, read: async () => out })(NAME, 8091);
    expect(await at(JSON.stringify({ AllowFunnel: { [`${NAME}:443`]: true } }))).toBe("funnel");
    expect(await at(JSON.stringify({ Web: { [`${NAME}:443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:9999" } } } } }))).toBe("other");
    expect(await at(undefined)).toBe("unknown"); // failed, timed out, or not allowed as this user
    expect(await at("not json")).toBe("unknown");
    expect(await at(ours(8091), undefined as unknown as string)).toBe("ours");
    expect(await createServeStatus({ now: () => 0, bin: () => undefined, read: async () => ours(8091) })(NAME, 8091)).toBe("unknown"); // no binary
    expect(await createServeStatus({ now: () => 0, bin: () => "/x", read: () => Promise.reject(new Error("boom")) })(NAME, 8091)).toBe("unknown");
  });
  it("runs the binary with exactly serve status --json and no shell; a run past the timeout is undefined", async () => {
    const bin = join(dir, "tailscale"), argsFile = join(dir, "args");
    writeFileSync(bin, `#!/bin/sh\nprintf '%s\\n' "$@" > '${argsFile}'\necho '{}'\n`); chmodSync(bin, 0o755);
    expect(await readServeConfig(bin, 5_000)).toBe("{}\n");
    expect(readFileSync(argsFile, "utf8")).toBe("serve\nstatus\n--json\n");
    const slow = join(dir, "slow");
    writeFileSync(slow, "#!/bin/sh\nsleep 5\necho '{}'\n"); chmodSync(slow, 0o755);
    const t0 = Date.now();
    expect(await readServeConfig(slow, 300)).toBeUndefined();
    expect(Date.now() - t0).toBeLessThan(3_000);
    const fail = join(dir, "fail");
    writeFileSync(fail, "#!/bin/sh\necho 'access denied' >&2\nexit 1\n"); chmodSync(fail, 0o755);
    expect(await readServeConfig(fail, 5_000)).toBeUndefined();
    expect(await readServeConfig(join(dir, "missing"), 5_000)).toBeUndefined();
  });
  it("takes tailscale on PATH by absolute path only, else the Mac app's CLI", () => {
    expect(serverTailscaleBin(() => "/usr/bin/tailscale", () => false)).toBe("/usr/bin/tailscale");
    expect(serverTailscaleBin(() => "rel/tailscale", () => false)).toBeUndefined();
    expect(serverTailscaleBin(() => undefined, (p) => p.startsWith("/Applications/"), "darwin")).toBe("/Applications/Tailscale.app/Contents/MacOS/Tailscale");
    // launchd's PATH usually lacks Homebrew's folders: they're looked in on a Mac, before the app's CLI (backend on a0056511).
    expect(serverTailscaleBin(() => undefined, () => true, "darwin")).toBe("/opt/homebrew/bin/tailscale");
    expect(serverTailscaleBin(() => undefined, (p) => p === "/usr/local/bin/tailscale", "darwin")).toBe("/usr/local/bin/tailscale");
    expect(serverTailscaleBin(() => undefined, (p) => p === "/opt/homebrew/bin/tailscale", "linux")).toBeUndefined();
  });
});

async function owner(s: RunningServer) {
  const token = readFileSync(join(dir, "service-token"), "utf8").trim();
  const link = await (await fetch(`${s.url}/api/local-signin/new`, { method: "POST", headers: { authorization: `Bearer ${token}` } })).json() as { link: string };
  const l = await fetch(link.link, { redirect: "manual" });
  const cookie = (l.headers.get("set-cookie") ?? "").split(";")[0]!;
  const csrf = (await (await fetch(`${s.url}/api/session`, { headers: { cookie } })).json() as { csrfToken: string }).csrfToken;
  const h = { "content-type": "application/json", cookie, "x-csrf-token": csrf };
  const e = await (await fetch(`${s.url}/api/2fa/enroll`, { method: "POST", headers: h, body: "{}" })).json() as { secret: string };
  const c = await fetch(`${s.url}/api/2fa/confirm`, { method: "POST", headers: h, body: JSON.stringify({ code: codeAt(base32Decode(e.secret), Math.floor(Date.now() / 30_000)) }) });
  expect(c.status).toBe(200);
  // The session is renewed once the two-step passes.
  const renewed = c.headers.getSetCookie().map((x) => x.split(";")[0]!).find((x) => x.split("=")[0] === cookie.split("=")[0]);
  return { cookie: renewed ?? cookie };
}

describe("D107: GET /api/remote-access/tailscale", () => {
  it("off: {on:false}; on: the name, the listener's port and serve's state, owner only", async () => {
    srv = await startServer({ port: 0, dataDir: dir, serverKeyPath: join(keyDir, "k", "server.key") });
    let { cookie } = await owner(srv);
    const off = await fetch(`${srv.url}/api/remote-access/tailscale`, { headers: { cookie } });
    expect(off.status).toBe(200);
    expect(await off.json()).toEqual({ on: false });
    await srv.stop();
    rmSync(dir, { recursive: true, force: true }); dir = mkdtempSync(join(tmpdir(), "orcie-tsra-")); // a fresh install, so the owner enrols again

    const asked: Array<[string, number]> = [];
    srv = await startServer({ port: 0, dataDir: dir, serverKeyPath: join(keyDir, "k", "server.key"), tailscaleHost: "Mac.Tail1234.ts.net", tailscalePort: 0,
      tailscaleServe: async (n, p) => { asked.push([n, p]); return "none"; } });
    ({ cookie } = await owner(srv));
    const port = Number(new URL(srv.tailscaleListenUrl!).port);
    const r = await fetch(`${srv.url}/api/remote-access/tailscale`, { headers: { cookie } });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ on: true, name: NAME, port, serve: "none" });
    expect(asked).toEqual([[NAME, port]]);
    // Nobody signed in gets nothing.
    expect((await fetch(`${srv.url}/api/remote-access/tailscale`)).status).toBeGreaterThanOrEqual(400);
  });
  it("a member or viewer gets nothing (QA on a0056511)", async () => {
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true });
    const token = readFileSync(join(dir, "service-token"), "utf8").trim();
    const login = async (as: object) => {
      const l = await fetch(`${srv!.url}/api/test/login`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(as) });
      return (l.headers.getSetCookie().find((c) => c.startsWith("sid=")) ?? "").split(";")[0]!;
    };
    const owner = await login({ as: "owner" });
    const ocsrf = ((await (await fetch(`${srv.url}/api/session`, { headers: { cookie: owner } })).json()) as { csrfToken: string }).csrfToken;
    const ocall = (m: string, path: string, b: unknown) => fetch(`${srv!.url}${path}`, { method: m, headers: { "content-type": "application/json", cookie: owner, "x-csrf-token": ocsrf }, body: JSON.stringify(b) });
    expect((await fetch(`${srv.url}/api/remote-access/tailscale`, { headers: { cookie: owner } })).status).toBe(200);
    for (const [email, role] of [["mia@example.com", "member"], ["vic@example.com", "viewer"]] as const) {
      const cookie = await login({ as: "person", email });
      const me = (await (await fetch(`${srv.url}/api/session`, { headers: { cookie } })).json()) as { personId: string };
      expect((await ocall("PATCH", `/api/people/${me.personId}`, { state: "approved" })).status).toBe(200);
      expect((await ocall("PUT", `/api/people/${me.personId}/access`, { role, canSend: role === "member", rooms: [], agents: [] })).status).toBe(200);
      const r = await fetch(`${srv.url}/api/remote-access/tailscale`, { headers: { cookie } });
      expect(r.status, role).toBeGreaterThanOrEqual(400);
      expect(await r.text(), role).not.toContain("\"on\"");
    }
  });
});
