import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

// #635 [automapal-orcie-fe-2]: the owner signs in to a site while holding the agent's browser for a help request, hands it back,
// and the agent's next navigate must be signed in the first time. The sidecar here is a real Chromium on a persistent profile
// (the container's Chromium has the same profile folder); removing it closes that Chromium, like the sidecar's own stop. The
// test site's session is a session cookie, so it lives only as long as that Chromium: a removal between hand-back and the
// next turn signs the agent out, which is the bug.
//
// Q158 [automapal-orcie-fe]: the server is a real one (the built dist) run by fixtures/p635-browser-server.mjs, since specs load
// as CommonJS and the server is ESM. The owner's take and hand-back are the owner's own POST /api/agents/:id/browser/take and
// /browser/release on that server, as the browser page sends them; its route, not this test, touches the sidecar.

const IDLE_MS = 10 * 60_000;
/** The test site's session cookie; a name long enough to find in Chromium's cookie database. */
const COOKIE = "p635_owner_sid";
const HARNESS = join(__dirname, "..", "fixtures", "p635-browser-server.mjs");

/** Wait until Chromium has written the cookie to the profile's cookie database. Chromium commits cookie changes in batches
 *  (about every 30 s), so a Chromium closed right after a sign-in can lose it; the sidecar's idle sweep only removes a browser
 *  after 10 idle minutes, long past that. The name is stored in plain text even where the value is encrypted (macOS). */
async function cookieOnDisk(profile: string): Promise<void> {
  const files = ["Default/Network/Cookies", "Default/Network/Cookies-journal", "Default/Cookies", "Default/Cookies-journal"].map((f) => join(profile, f));
  await expect.poll(() => files.some((f) => existsSync(f) && readFileSync(f).includes(COOKIE)), { timeout: 90_000, intervals: [1_000] }).toBe(true);
}

type Ready = { url: string; control: string; cookie: string; csrf: string; agentId: string; dmId: string };

/** A real server on its own data folder and port (not the e2e server on ORCIE_PORT: that one has no browser), its sidecar a
 *  Chromium on `profile`, the owner signed in past 2FA (the browser routes need it) and one agent hired. */
async function serverWith(profile: string, mode: "headless-shell" | "restart") {
  const child: ChildProcess = spawn(process.execPath, ["--no-warnings", HARNESS, profile, mode], { stdio: ["ignore", "pipe", "pipe"] });
  let out = "", err = "";
  child.stderr!.on("data", (d) => { err += d; });
  const ready = await new Promise<Ready>((resolve, reject) => {
    child.stdout!.on("data", (d) => {
      out += d;
      const line = out.split("\n").find((l) => l.startsWith("{"));
      if (line) resolve(JSON.parse(line) as Ready);
    });
    child.on("exit", (code) => reject(new Error(`p635 server exited ${code}: ${err}`)));
  });
  const ctl = async <T = Record<string, never>>(path: string, body: unknown = {}): Promise<T> => {
    const r = await fetch(`${ready.control}${path}`, { method: "POST", body: JSON.stringify(body) });
    const text = await r.text();
    expect(r.status, text).toBe(200);
    return JSON.parse(text) as T;
  };
  /** The owner's own calls on the server, with the session that passed 2FA. */
  const call = (method: string, path: string, body?: unknown) => fetch(`${ready.url}${path}`, { method, headers: { "content-type": "application/json", cookie: ready.cookie, "x-csrf-token": ready.csrf }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const agent = { id: ready.agentId, dmId: ready.dmId };
  /** One agent turn; the turn leases the sidecar (starting it if it isn't up) and releases it when it ends. */
  const turnNow = async () => { const r = await ctl<{ status: number }>("/turn"); expect(r.status).toBeLessThan(300); };
  /** The owner's hand-back, as the browser page sends it. */
  const release = async () => {
    const r = await call("POST", `/api/agents/${agent.id}/browser/release`, {});
    expect(r.status, await r.clone().text()).toBe(200);
    await ctl("/idle");
  };
  const sweepAfter = (ms: number) => ctl("/sweep", { ms });
  const advance = (ms: number) => ctl("/advance", { ms }); // the clock only: no sweep runs
  const help = () => ctl("/help"); // request_browser_help marks it in the sidecar
  /** Navigate the sidecar's page (the agent's, or the owner's through the live view: the same browser); its h1. */
  const goto = async (url: string) => (await ctl<{ h1: string }>("/goto", { url })).h1;
  const state = () => ctl<{ starts: string[]; removed: string[]; opened: string[][] }>("/state");
  const stop = async () => {
    if (child.exitCode !== null) return;
    const gone = new Promise((r) => child.once("exit", r));
    await fetch(`${ready.control}/stop`, { method: "POST" }).catch(() => child.kill("SIGTERM"));
    await gone;
  };
  return { agent, call, turnNow, release, sweepAfter, advance, help, goto, state, stop };
}

let site: Server;
let siteUrl = "";
test.beforeAll(async () => {
  site = createServer((req, res) => {
    if (req.url === "/login") {
      res.writeHead(302, { "set-cookie": `${COOKIE}=owner-signed-in; Path=/; HttpOnly; SameSite=Lax`, location: "/" });
      res.end();
      return;
    }
    const signedIn = new RegExp(`(?:^|;\\s*)${COOKIE}=owner-signed-in(?:;|$)`).test(req.headers.cookie ?? "");
    res.writeHead(200, { "content-type": "text/html" });
    res.end(`<!doctype html><title>test site</title><h1>${signedIn ? "Signed in" : "Signed out"}</h1>`);
  });
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
  const a = site.address();
  siteUrl = `http://127.0.0.1:${typeof a === "object" && a ? a.port : 0}`;
});
test.afterAll(async () => { await new Promise<void>((r) => site.close(() => r())); });

test("#635: a sign-in made while the owner holds the browser survives hand-back; the agent's next navigate is signed in", async () => {
  test.setTimeout(120_000);
  const profile = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "p635-profile-"));
  const s = await serverWith(profile, "headless-shell");
  try {
    // The help turn: the agent reaches a sign-in it can't do and asks the owner; its turn (and lease) ends.
    await s.turnNow();
    expect((await s.state()).starts, "the turn started the sidecar").toEqual([s.agent.id]);
    expect(await s.goto(siteUrl)).toBe("Signed out");
    await s.help();

    // The owner takes control and spends longer than the idle time; sweeps run meanwhile.
    const take = await s.call("POST", `/api/agents/${s.agent.id}/browser/take`, {});
    expect(take.status, await take.clone().text()).toBe(200);
    for (let i = 0; i < 30; i++) await s.sweepAfter(30_000);
    expect((await s.state()).removed, "held by the owner: kept").toEqual([]);
    expect(await s.goto(`${siteUrl}/login`)).toBe("Signed in"); // the owner, through the live view
    // Then the idle time passes with no sweep: the sweeps' busy refresh (#635) last ran before it, so from here only the
    // release route's touch can keep the browser (Q158: without it, the sweep below removes it).
    await s.advance(IDLE_MS);

    // Hand-back: the owner's POST /browser/release (its route touches the sidecar), then the next 30 s sweep runs before the resumed turn.
    await s.release();
    await s.sweepAfter(30_000);
    expect((await s.state()).removed, "the sweep after hand-back keeps the browser the owner signed in on").toEqual([]);

    // The resumed turn: its first navigate is signed in, on the same browser.
    await s.turnNow();
    expect((await s.state()).starts, "no fresh browser for the resumed turn").toEqual([s.agent.id]);
    expect(await s.goto(siteUrl)).toBe("Signed in");

    // Idle a full idle time after that turn: then it goes (the D62 rule still holds).
    await s.sweepAfter(IDLE_MS);
    expect((await s.state()).removed).toEqual([s.agent.id]);
  } finally {
    await s.stop();
    rmSync(profile, { recursive: true, force: true });
  }
});

// #635 reopened [automapal-orcie-be-3] (12-24, with #663 on main): the owner signs in, hands back, and the agent is idle past the
// idle time. The sweep removes the sidecar (a clean close since #663) and the next lease starts a new Chromium on the same
// profile, like the container's. A default profile deletes session-only cookies on every start, so the sign-in is gone while
// the site's persistent cookies survive. The sidecar's start seeds the profile (keepSessionCookies) so they are kept, and no
// old tab comes back. Full Chromium here: the headless shell keeps no Preferences, so it can't show this.
test("#635: a sign-in survives the idle sweep and a fresh Chromium on the same profile; no old tab is restored", async () => {
  // Two cold starts of full Chromium: a startup cost, not a speed claim. Under CI load (load average ~36-49) one start took
  // longer than Playwright's 30 s launch default, so the lease failed; each launch gets 120 s, the cookie commit up to 90 s, and the test 420 s.
  test.setTimeout(420_000);
  // The sidecar's Chromium only runs in the Linux container (packages/browser/Dockerfile), so this restart is tested on Linux.
  // On macOS the fresh Chromium did not send the cookie although it was on disk (3 of 3 runs, 12-24): Mac Chromium keeps its
  // cookies under the Keychain, a different store from the container's, so a Mac run says nothing about the container.
  test.skip(process.platform !== "linux", "the browser sidecar's Chromium runs only in the Linux container");
  const profile = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "p635-restart-"));
  // Full Chromium, the profile seeded by keepSessionCookies (what main.mjs runs before it spawns Chromium) before each start.
  const s = await serverWith(profile, "restart");
  try {
    await s.turnNow();
    await s.help(); // the agent asked for help
    const take = await s.call("POST", `/api/agents/${s.agent.id}/browser/take`, {});
    expect(take.status, await take.clone().text()).toBe(200);
    expect(await s.goto(`${siteUrl}/login`)).toBe("Signed in");
    await cookieOnDisk(profile);

    // Hand-back (the owner's POST /browser/release), then no turn for longer than the idle time: the sweep removes the
    // sidecar, as it should (D62).
    await s.release();
    for (let i = 0; i < 25; i++) await s.sweepAfter(30_000);
    expect((await s.state()).removed).toEqual([s.agent.id]);

    // The next turn: a fresh Chromium on the same profile, and its first navigate is signed in.
    await s.turnNow();
    const st = await s.state();
    expect(st.starts).toEqual([s.agent.id, s.agent.id]);
    expect((st.opened[1] ?? []).filter((u) => u.startsWith(siteUrl)), "no tab of the last session is restored").toEqual([]);
    expect(await s.goto(siteUrl)).toBe("Signed in");
  } finally {
    await s.stop();
    rmSync(profile, { recursive: true, force: true });
  }
});
