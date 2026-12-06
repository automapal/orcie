import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
