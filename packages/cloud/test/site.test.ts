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
