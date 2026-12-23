// #845 part 2 [automapal-orcie-be]: a release writes a new site/index.html and the running cloud serves it, with no restart.
import { copyFileSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createCloudServer } from "../src/server.js";
import { watchSite } from "../src/site.js";
import { makeCloud, TEST_NOW } from "./helpers.js";

const repo = join(__dirname, "../../..");
const version = (html: string) => /Or download Orcie ([0-9][0-9A-Za-z.-]*)</.exec(html)?.[1];

describe("watchSite (#845 part 2)", () => {
  it("serves the new download version after a release rewrites index.html, on the same running cloud", async () => {
    const dir = mkdtempSync(join(tmpdir(), "site-845-"));
    const c = makeCloud();
    copyFileSync(join(repo, "site/index.html"), join(dir, "index.html"));
    const old = version(readFileSync(join(dir, "index.html"), "utf8"));
    expect(old).toBeTruthy();
    const { server } = createCloudServer({ store: c.store, nowMs: () => TEST_NOW * 1000, site: watchSite(dir, { checkMs: 0 }) });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      expect(version(await (await fetch(`${base}/`)).text())).toBe(old);
      // What the release's generator step does: the page is written again with the new version, in place.
      const html = readFileSync(join(dir, "index.html"), "utf8").replaceAll(`Orcie ${old}<`, "Orcie 9.9.9<");
      writeFileSync(join(dir, "index.html"), html);
      expect(version(await (await fetch(`${base}/`)).text())).toBe("9.9.9");
      // A deploy that copies the folder and renames the file in.
      writeFileSync(join(dir, "next.tmp"), html.replaceAll("Orcie 9.9.9<", "Orcie 9.9.10<"));
      renameSync(join(dir, "next.tmp"), join(dir, "index.html"));
      expect(version(await (await fetch(`${base}/`)).text())).toBe("9.9.10");
    } finally { server.close(); c.store.close(); rmSync(dir, { recursive: true, force: true }); }
  });

  it("checks the folder at most once per checkMs, picks up new files, and keeps the last site if the folder goes away", () => {
    const dir = mkdtempSync(join(tmpdir(), "site-845-"));
    let now = 0;
    try {
      writeFileSync(join(dir, "index.html"), "one");
      const site = watchSite(dir, { checkMs: 1000, nowMs: () => now });
      expect(String(site.get("/")?.body)).toBe("one");
      writeFileSync(join(dir, "index.html"), "two!");
      writeFileSync(join(dir, "privacy.html"), "privacy");
      now = 999;
      expect(String(site.get("/")?.body)).toBe("one"); // not checked yet
      now = 1000;
      expect(String(site.get("/")?.body)).toBe("two!");
      expect(String(site.get("/privacy")?.body)).toBe("privacy");
      rmSync(dir, { recursive: true, force: true });
      now = 3000;
      expect(String(site.get("/")?.body)).toBe("two!");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
