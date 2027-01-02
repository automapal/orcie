// #635 audit (Q31): "Browser sign-in doesn't hold after the owner hands the browser back". One test per criterion of the issue
// and its done-when line. A criterion that holds is a plain `it`; a gap is an `it.fails` naming it. The hand-back route itself
// (POST /browser/release counts as use) runs through a whole server in d62-on-demand.test.ts; this file checks the manager
// behind it, the stop that writes the cookies, the profile seed, and the e2e spec the done-when asks for. Author: [automapal-orcie-be]
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { keepSessionCookies } from "@orcie/browser/profile";
import { SIDECAR_STOP_S } from "../../src/adapters/docker-runtime.js";
import { createBrowserSidecars } from "../../src/domain/browser-sidecars.js";

const repo = resolve(import.meta.dirname, "../../../..");
const read = (p: string) => readFileSync(join(repo, p), "utf8");
const IDLE = 10 * 60_000;
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe("#635 audit: the owner's sign-in holds after hand-back", () => {
  it("want 1: after hand-back the agent's next turn gets the same browser the owner used (no removal, no fresh start)", async () => {
    // Two guards, each checked alone: sweeps count the owner's hold as use, and the hand-back (touch) restarts the idle time.
    const rig = () => {
      const r = { now: Date.parse("2027-01-01T10:00:00Z"), busy: false, starts: [] as string[], removed: [] as string[] };
      const s = createBrowserSidecars({
        clock: { now: () => new Date(r.now) }, idleMs: IDLE, readyMs: 1000, busy: () => r.busy,
        port: {
          async startBrowser(id) { r.starts.push(id); }, async removeBrowser(id) { r.removed.push(id); },
          async browserControl() { return { holder: "agent" }; }, async freeMemoryMb() { return undefined; },
        },
      });
      return { r, s };
    };
    const nextTurn = async ({ r, s }: ReturnType<typeof rig>, why: string) => {
      r.now += 30_000; await s.sweep(); // the sweep right after hand-back
      expect(r.removed, why).toEqual([]);
      const next = await s.lease("a"); expect(next.ok).toBe(true); next.release();
      expect(r.starts, `${why}: same browser, one start`).toEqual(["a"]);
    };
    { // The owner holds past the idle time with sweeps running, and the hand-back is not touched: the hold kept it in use.
      const x = rig(); const help = await x.s.lease("a"); help.release();
      x.r.busy = true;
      for (let i = 0; i < 30; i++) { x.r.now += 30_000; await x.s.sweep(); }
      expect(x.r.removed, "held by the owner: kept").toEqual([]);
      x.r.busy = false;
      await nextTurn(x, "the hold counted as use");
    }
    { // No sweep ran during the hold; the hand-back's touch alone starts the idle time again.
      const x = rig(); const help = await x.s.lease("a"); help.release();
      x.r.now += IDLE + 60_000; x.s.touch("a");
      await nextTurn(x, "the hand-back counted as use");
    }
    // The real route does the touch after the sidecar confirms the release (and d62-on-demand checks it over HTTP).
    const route = read("packages/server/src/adapters/http/server.ts");
    const at = route.indexOf('case "POST /api/agents/:id/browser/release": {');
    expect(at).toBeGreaterThan(0);
    expect(route.slice(at, at + 1200)).toMatch(/if \(!released\) return down\(\);\s*sidecars\.touch\(a\.id\);/);
    expect(read("packages/server/test/browser/d62-on-demand.test.ts")).toContain("the hand-back counts as use (#635)");
  });

  it("want 2: the cookies the owner set reach the profile when the sidecar stops (graceful stop, Chromium closed over CDP)", () => {
    expect(SIDECAR_STOP_S).toBeGreaterThanOrEqual(10);
    const rt = read("packages/server/src/adapters/docker-runtime.ts");
    expect(rt).toMatch(/await stopGracefully\(target\); await removeSidecar\(/);
    expect(rt).toMatch(/await stopGracefully\(`\$\{base\}-browser`\); await exec\(\["rm", "--force"/);
    const main = read("packages/browser/src/main.mjs");
    expect(main).toMatch(/process\.once\("SIGTERM", \(\) => \{ void shutdown\(\); \}\)/);
    expect(main).toMatch(/await cdpCall\("Browser\.close"\)/);
    // The sidecar waits at most 8 s for Chromium, inside the server's stop time.
    const wait = Number(/setTimeout\(r, (\d+)\)\)\]\);\s*\}\s*for \(const p of procs/.exec(main)?.[1]);
    expect(wait).toBeLessThan(SIDECAR_STOP_S * 1000);
  });

  it("want 3: a new Chromium on the same profile keeps session-only sign-in cookies and restores no old tab", () => {
    const p = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "d635-")); dirs.push(p);
    mkdirSync(join(p, "Default/Sessions"), { recursive: true });
    writeFileSync(join(p, "Default/Sessions/Tabs_1"), "old tab");
    keepSessionCookies(p);
    expect(JSON.parse(readFileSync(join(p, "Default/Preferences"), "utf8")).session.restore_on_startup).toBe(1);
    expect(existsSync(join(p, "Default/Sessions")), "no old tab comes back").toBe(false);
    expect(read("packages/browser/src/main.mjs")).toMatch(/const chromiumArgs = \(\) => \{[\s\S]{0,400}keepSessionCookies\(PROFILE\);/);
  });

  it("done-when: an e2e test signs in during help on a cookie-session test site, hands back, and the next navigate is signed in the first time", () => {
    const spec = read("packages/e2e/tests/p635-signin-holds.spec.ts");
    expect(spec).toMatch(/"set-cookie": `\$\{COOKIE\}=owner-signed-in; Path=\/; HttpOnly; SameSite=Lax`/); // a session cookie (no Expires)
    const harness = read("packages/e2e/fixtures/p635-browser-server.mjs"); // the spec's server and its Chromium sidecar (Q158)
    expect(harness).toContain("chromium.launchPersistentContext(profile");
    expect(spec).toMatch(/\/browser\/take`[\s\S]*await s\.goto\(`\$\{siteUrl\}\/login`\)\)\.toBe\("Signed in"\)[\s\S]*await s\.release\(\);/);
    expect(spec).toMatch(/await s\.release\(\);[\s\S]*await s\.turnNow\(\);[\s\S]*expect\(await s\.goto\(siteUrl\)\)\.toBe\("Signed in"\)/);
    expect(harness).toMatch(/locator\("h1"\)\.textContent\(\{ timeout: 2_000 \}\)/); // the first navigate, no retry
    expect(read("packages/e2e/playwright.config.ts")).toMatch(/testDir: "\.\/tests"/); // the desktop project runs every spec
  });

  it("done-when: the e2e hand-back is the owner's POST /browser/release on a real server, not a direct sidecars.touch (Q158)", () => {
    // [automapal-orcie-fe] The spec spawns a real server (the built dist, startServer) with a Chromium-backed runtime and makes the
    // owner's release call on it, so the release route's touch is what keeps the browser the owner signed in on; d62-on-demand
    // still checks the same route with a fake sidecar.
    const spec = read("packages/e2e/tests/p635-signin-holds.spec.ts");
    const harness = read("packages/e2e/fixtures/p635-browser-server.mjs");
    expect(spec).toMatch(/call\("POST", `\/api\/agents\/\$\{agent\.id\}\/browser\/release`, \{\}\)/);
    expect(spec).toContain('join(__dirname, "..", "fixtures", "p635-browser-server.mjs")');
    expect(harness).toMatch(/import \{ startServer \} from "\.\.\/\.\.\/server\/dist\/adapters\/http\/server\.js";[\s\S]*await startServer\(/);
    expect(harness).not.toMatch(/sidecars\.touch\(|createBrowserSidecars\(|browser\/release/);
    expect(spec).toMatch(/await s\.advance\(IDLE_MS\);\s*\/\/[^\n]*\n\s*await s\.release\(\);\s*await s\.sweepAfter\(30_000\);/); // only the route's touch can keep it
    expect(spec).not.toMatch(/sidecars\.touch\(|createBrowserSidecars\(/);
  });
});
