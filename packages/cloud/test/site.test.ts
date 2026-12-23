import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadSite } from "../src/site.js";

describe("loadSite", () => {
  it("answers /x for x.html (old links), skips typeless files, and leaves index.html at / only", () => {
    const dir = mkdtempSync(join(tmpdir(), "site-"));
    try {
      writeFileSync(join(dir, "index.html"), "home");
      writeFileSync(join(dir, "privacy.html"), "privacy");
      writeFileSync(join(dir, "terms.html"), "terms page");
      writeFileSync(join(dir, "terms"), "plain file");
      writeFileSync(join(dir, ".env"), "secret");
      const s = loadSite(dir);
      expect(String(s.get("/privacy")?.body)).toBe("privacy");
      expect(String(s.get("/privacy.html")?.body)).toBe("privacy");
      expect(String(s.get("/")?.body)).toBe("home");
      expect(s.has("/index")).toBe(false);
      expect(String(s.get("/terms")?.body)).toBe("terms page"); // the typeless file "terms" is never served
      expect(s.has("/.env")).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

// #643 part 2: the download page. Author: automapal-orcie-fe-3.
describe("site/download.html", () => {
  const repo = join(__dirname, "../../..");
  const page = () => String(loadSite(join(repo, "site")).get("/download")?.body ?? "");
  it("is served at /download, with no script (the site's CSP allows none) and one main landmark", () => {
    const html = page();
    expect(html).toContain("<h1>Download Orcie</h1>");
    expect(html).not.toMatch(/<script|\son[a-z]+=|javascript:/i);
    expect(html.match(/<main\b/g)).toHaveLength(1);
  });
  it("names the installer's own address and the key fingerprint install.sh pins", () => {
    const html = page(), sh = readFileSync(join(repo, "scripts/install.sh"), "utf8");
    expect(html).toContain("curl -fsSL https://orcie.automapal.com/releases/install.sh | sh");
    expect(html).toContain("| ORCIE_MIRROR=automapal sh");
    const fp = /^RELEASE_KEY_FP="([^"]+)"/m.exec(sh)?.[1];
    expect(fp).toBeTruthy();
    expect(html).toContain(`<code>${fp}</code>`);
    expect(sh).toContain('bname="orcie-$VERSION-$plat-$narch"'); // the binary names in the page's table
    for (const p of ["darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64"]) expect(html).toContain(`orcie-X.Y.Z-${p}`);
  });
});

// #643: the home page's download section, written by tools/site-downloads.mjs from the latest release. [automapal-orcie-frontend]
describe("site/index.html downloads", () => {
  const repo = join(__dirname, "../../..");
  const page = () => String(loadSite(join(repo, "site")).get("/")?.body ?? "");
  it("has the one-liner, the four machines and a sha256 for each file it offers, with no script", () => {
    const html = page();
    const s = html.slice(html.indexOf("<!-- downloads:start"), html.indexOf("<!-- downloads:end -->"));
    expect(s).toContain("curl -fsSL https://orcie.automapal.com/releases/install.sh | sh");
    for (const l of ["macOS, Apple silicon", "macOS, Intel", "Linux, x86_64", "Linux, arm64"]) expect(s).toContain(l);
    const links = [...s.matchAll(/<a class="btn dl-btn" href="([^"]+)"[^>]*>.*?<\/a><span class="dl-sum">.*?<code>([0-9a-f]{64})<\/code>/g)];
    expect(links.length).toBeGreaterThan(0);
    for (const [, href] of links) expect(href).toMatch(/^https:\/\/github\.com\/automapal\/orcie-releases\/releases\/download\/v\d+\.\d+\.\d+\/orcie-\d+\.\d+\.\d+(\.tar\.gz|-(darwin|linux)-(arm64|x64))$/);
    expect(links.length).toBe((s.match(/class="btn dl-btn"/g) ?? []).length); // every button has its sha256
    expect(html).not.toMatch(/<script|\son[a-z]+=|javascript:/i);
    expect(html).not.toContain("Coming soon");
  });
  it("says it runs on your own computer, macOS or Linux, not only a Mac", () => {
    const html = page();
    expect(html).toContain("<h1>A team of AI agents, running on your own computer.</h1>");
    expect(html).toContain("Early access · macOS and Linux");
    expect(html).not.toMatch(/<title>[^<]*Mac<\/title>|<h1>[^<]*Mac[^<]*<\/h1>/);
  });
});
