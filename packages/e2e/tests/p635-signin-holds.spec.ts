import { createServer, type Server } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, expect, test, type BrowserContext } from "@playwright/test";
// The server's own sidecar manager (a domain file with no adapter imports), never a copy here.
import { createBrowserSidecars } from "../../server/src/domain/browser-sidecars";
// The sidecar's own profile seed, run by main.mjs before each Chromium start (#635 reopened).
import { keepSessionCookies } from "../../browser/src/profile.mjs";

// #635 [automapal-orcie-fe-2]: the owner signs in to a site while holding the agent's browser for a help request, hands it back,
// and the agent's next navigate must be signed in the first time. The sidecar here is a real Chromium on a persistent profile
// (the container's Chromium has the same profile folder); removing it closes that Chromium, like the sidecar's own stop. The
// test site's session is a session cookie, so it lives only as long as that Chromium: a removal between hand-back and the
// next turn signs the agent out, which is the bug.

const IDLE_MS = 10 * 60_000;
/** The test site's session cookie; a name long enough to find in Chromium's cookie database. */
const COOKIE = "p635_owner_sid";

/** Wait until Chromium has written the cookie to the profile's cookie database. Chromium commits cookie changes in batches
 *  (about every 30 s), so a Chromium closed right after a sign-in can lose it; the sidecar's idle sweep only removes a browser
 *  after 10 idle minutes, long past that. The name is stored in plain text even where the value is encrypted (macOS). */
async function cookieOnDisk(profile: string): Promise<void> {
  const files = ["Default/Network/Cookies", "Default/Network/Cookies-journal", "Default/Cookies", "Default/Cookies-journal"].map((f) => join(profile, f));
  await expect.poll(() => files.some((f) => existsSync(f) && readFileSync(f).includes(COOKIE)), { timeout: 90_000, intervals: [1_000] }).toBe(true);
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
  const profile = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "p635-profile-"));
  let now = Date.parse("2026-12-22T10:00:00Z");
  let ctx: BrowserContext | undefined;
  const starts: string[] = [], removed: string[] = [];
  let busy = false;
  const sidecars = createBrowserSidecars({
    clock: { now: () => new Date(now) },
    idleMs: IDLE_MS, readyMs: 30_000,
    busy: () => busy,
    port: {
      async startBrowser(id) { starts.push(id); ctx = await chromium.launchPersistentContext(profile, { headless: true }); },
      async removeBrowser(id) { removed.push(id); await ctx?.close(); ctx = undefined; },
      async browserControl() { return ctx ? { pages: ctx.pages().length } : undefined; },
      async freeMemoryMb() { return undefined; },
    },
  });
  const page = async () => ctx!.pages()[0] ?? await ctx!.newPage();
  try {
    // The help turn: the agent reaches a sign-in it can't do and asks the owner; its turn (and lease) ends.
    const help = await sidecars.lease("a");
    expect(help.ok).toBe(true);
    await (await page()).goto(siteUrl);
    await expect((await page()).locator("h1")).toHaveText("Signed out");
    help.release();

    // The owner takes control and spends longer than the idle time; sweeps run meanwhile.
    busy = true;
    for (let i = 0; i < 30; i++) { now += 30_000; await sidecars.sweep(); }
    expect(removed, "held by the owner: kept").toEqual([]);
    const owner = await page(); // the live view drives the same browser
    await owner.goto(`${siteUrl}/login`);
    await expect(owner.locator("h1")).toHaveText("Signed in");

    // Hand-back (the release route touches the sidecar), then the next 30 s sweep runs before the resumed turn.
    busy = false;
    sidecars.touch("a");
    now += 30_000;
    await sidecars.sweep();
    expect(removed, "the sweep after hand-back keeps the browser the owner signed in on").toEqual([]);

    // The resumed turn: its first navigate is signed in, on the same browser.
    const next = await sidecars.lease("a");
    expect(next.ok).toBe(true);
    expect(starts, "no fresh browser for the resumed turn").toEqual(["a"]);
    const agent = await page();
    await agent.goto(siteUrl);
    await expect(agent.locator("h1")).toHaveText("Signed in", { timeout: 2_000 });
    next.release();

    // Idle a full idle time after that turn: then it goes (the D62 rule still holds).
    now += IDLE_MS;
    await sidecars.sweep();
    expect(removed).toEqual(["a"]);
  } finally {
    await ctx?.close().catch(() => undefined);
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
  let now = Date.parse("2026-12-24T10:00:00Z");
  let ctx: BrowserContext | undefined;
  const starts: string[] = [], removed: string[] = [], opened: string[][] = [];
  const sidecars = createBrowserSidecars({
    clock: { now: () => new Date(now) },
    idleMs: IDLE_MS, readyMs: 30_000,
    busy: () => false,
    port: {
      async startBrowser(id) {
        starts.push(id);
        keepSessionCookies(profile); // what main.mjs runs before it spawns Chromium
        ctx = await chromium.launchPersistentContext(profile, { channel: "chromium", headless: true, timeout: 120_000 });
        await new Promise((r) => setTimeout(r, 500)); // a restored tab would open by now
        opened.push(ctx.pages().map((p) => p.url()));
      },
      async removeBrowser(id) { removed.push(id); await ctx?.close(); ctx = undefined; },
      async browserControl() { return ctx ? { pages: ctx.pages().length } : undefined; },
      async freeMemoryMb() { return undefined; },
    },
  });
  const page = async () => ctx!.pages()[0] ?? await ctx!.newPage();
  try {
    const help = await sidecars.lease("a");
    expect(help.ok).toBe(true);
    const owner = await page();
    await owner.goto(`${siteUrl}/login`);
    await expect(owner.locator("h1")).toHaveText("Signed in");
    await cookieOnDisk(profile);
    help.release();

    // Hand-back, then no turn for longer than the idle time: the sweep removes the sidecar, as it should (D62).
    sidecars.touch("a");
    for (let i = 0; i < 25; i++) { now += 30_000; await sidecars.sweep(); }
    expect(removed).toEqual(["a"]);

    // The next turn: a fresh Chromium on the same profile, and its first navigate is signed in.
    const next = await sidecars.lease("a");
    expect(next.ok).toBe(true);
    expect(starts).toEqual(["a", "a"]);
    expect((opened[1] ?? []).filter((u) => u.startsWith(siteUrl)), "no tab of the last session is restored").toEqual([]);
    const agent = await page();
    await agent.goto(siteUrl);
    await expect(agent.locator("h1")).toHaveText("Signed in", { timeout: 2_000 });
    next.release();
  } finally {
    await ctx?.close().catch(() => undefined);
    rmSync(profile, { recursive: true, force: true });
  }
});
