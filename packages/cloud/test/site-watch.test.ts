// #845: a release deploys a new site/index.html and the cloud serves it with no restart. [automapal-orcie-be-2]
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createCloudServer } from "../src/server.js";
import { loadSite, watchSite } from "../src/site.js";
import { makeCloud, TEST_NOW } from "./helpers.js";
// @ts-expect-error: the generator is plain JS with no types
import { filesOf, render, splice } from "../../../tools/site-downloads.mjs";

const repo = join(__dirname, "../../..");
const SHA = "a".repeat(64);
/** site/index.html as tools/site-downloads.mjs writes it for release `v`. */
function pageFor(v: string): string {
  const url = (n: string) => `https://github.com/automapal/orcie-releases/releases/download/v${v}/${n}`;
  const names = [`orcie-${v}.tar.gz`, `orcie-${v}-darwin-arm64`, `orcie-${v}-linux-x64`];
  const files = filesOf({ tag_name: `v${v}`, assets: names.map((name) => ({ name, browser_download_url: url(name) })) }, Object.fromEntries(names.map((n) => [n, SHA])));
  return splice(readFileSync(join(repo, "site/index.html"), "utf8"), render(files)) as string;
}
/** Puts `body` in place the way rsync does: a hidden temp file, renamed over the old one. */
function deploy(dir: string, name: string, body: string, mtimeS: number): void {
  const tmp = join(dir, `.${name}.tmp`);
  writeFileSync(tmp, body);
  utimesSync(tmp, mtimeS, mtimeS);
  renameSync(tmp, join(dir, name));
}

describe("watchSite", () => {
  it("serves the old site until the look-again time, then the folder as it is now; a hidden or broken read never replaces it", () => {
    const dir = mkdtempSync(join(tmpdir(), "site-watch-"));
    try {
      let now = 1_000_000;
      deploy(dir, "index.html", "one", 100);
      const s = watchSite(dir, { everyMs: 5000, nowMs: () => now });
      expect(String(s.get("/")?.body)).toBe("one");
      deploy(dir, "index.html", "two", 200);
      writeFileSync(join(dir, ".index.html.part"), "half"); // a copy in flight is never read
      now += 4999;
      expect(String(s.get("/")?.body)).toBe("one"); // not yet looked again
      now += 1;
      expect(String(s.get("/")?.body)).toBe("two");
      expect(String(s.get("/index.html")?.body)).toBe("two");
      writeFileSync(join(dir, "privacy.html"), "p");
      now += 5000;
      expect(String(s.get("/privacy")?.body)).toBe("p"); // a new page is served too
      rmSync(dir, { recursive: true, force: true });
      now += 5000;
      expect(String(s.get("/")?.body)).toBe("two"); // the folder went away: the last good site stays
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("symlinks in the site folder (QA-1 on #845 r2)", () => {
  it("are never followed, at start or after a change, so a link to a file outside the folder isn't served", () => {
    const root = mkdtempSync(join(tmpdir(), "site-links-")), dir = join(root, "site");
    try {
      mkdirSync(dir);
      writeFileSync(join(root, "outside.txt"), "the VM's secret");
      deploy(dir, "index.html", "one", 100);
      symlinkSync("../outside.txt", join(dir, "leak.txt"));
      symlinkSync(join(root, "outside.txt"), join(dir, "abs.txt"));
      expect(loadSite(dir).get("/leak.txt")).toBeUndefined();
      expect(loadSite(dir).get("/abs.txt")).toBeUndefined();
      let now = 0;
      const s = watchSite(dir, { everyMs: 5000, nowMs: () => now });
      expect(s.get("/leak.txt")).toBeUndefined();
      symlinkSync("../outside.txt", join(dir, "later.txt")); // one more link, deployed later
      deploy(dir, "index.html", "two", 200);
      now += 5000;
      expect(String(s.get("/")?.body)).toBe("two");
      expect(s.get("/later.txt")).toBeUndefined();
      rmSync(join(dir, "index.html"));
      symlinkSync("../outside.txt", join(dir, "index.html")); // the page itself swapped for a link
      now += 5000;
      expect(String(s.get("/")?.body)).not.toContain("secret");
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe("the cloud after a release (#845)", () => {
  it("serves 'Or download Orcie X' for the new release with no restart", async () => {
    const dir = mkdtempSync(join(tmpdir(), "site-release-"));
    const c = makeCloud();
    let now = TEST_NOW * 1000;
    deploy(dir, "index.html", pageFor("0.1.241"), 100);
    const { server } = createCloudServer({ store: c.store, nowMs: () => now, site: watchSite(dir, { nowMs: () => now }) });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const home = async () => (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`)).text();
    try {
      expect(await home()).toContain("<h3 id=\"downloads\">Or download Orcie 0.1.241</h3>");
      deploy(dir, "index.html", pageFor("0.1.242"), 200); // what the release flow's site deploy does
      now += 5000;
      const html = await home();
      expect(html).toContain("<h3 id=\"downloads\">Or download Orcie 0.1.242</h3>");
      expect(html).toContain("/download/v0.1.242/orcie-0.1.242-linux-x64");
      expect(html).toContain("/download/v0.1.242/orcie-0.1.242-darwin-arm64"); // owner #3241: the Mac rows too
      expect(html).not.toContain("0.1.241");
    } finally { server.close(); c.store.close(); rmSync(dir, { recursive: true, force: true }); }
  });
});
