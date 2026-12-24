// [automapal-orcie-be-3] #635 (reopened): the profile seed main.mjs runs before each Chromium start keeps session cookies
// (restore_on_startup = 1) and drops the saved session, so no old tab or its form state comes back. The e2e
// p635-signin-holds.spec.ts shows it with a real Chromium; this pins the file handling.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { keepSessionCookies, RESTORE_LAST_SESSION } from "@orcie/browser/profile";

const dirs: string[] = [];
const profile = () => { const d = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), "seed-")); dirs.push(d); return d; };
const prefs = (p: string) => JSON.parse(readFileSync(join(p, "Default/Preferences"), "utf8"));
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe("keepSessionCookies (#635)", () => {
  it("a new profile gets restore_on_startup = 1", () => {
    const p = profile();
    expect(keepSessionCookies(p)).toEqual({ wrote: true });
    expect(prefs(p)).toEqual({ session: { restore_on_startup: RESTORE_LAST_SESSION } });
  });

  it("an existing profile keeps its other preferences; a second start writes nothing", () => {
    const p = profile();
    mkdirSync(join(p, "Default"));
    writeFileSync(join(p, "Default/Preferences"), JSON.stringify({ profile: { name: "x" }, session: { restore_on_startup: 5, startup_urls: [] } }));
    keepSessionCookies(p);
    expect(prefs(p)).toEqual({ profile: { name: "x" }, session: { restore_on_startup: 1, startup_urls: [] } });
    expect(keepSessionCookies(p)).toEqual({ wrote: false });
    expect(existsSync(join(p, "Default/Preferences.orcie-tmp"))).toBe(false);
  });

  it("a corrupt Preferences file is replaced, not a crash", () => {
    const p = profile();
    mkdirSync(join(p, "Default"));
    writeFileSync(join(p, "Default/Preferences"), "{not json");
    expect(keepSessionCookies(p)).toEqual({ wrote: true });
    expect(prefs(p).session.restore_on_startup).toBe(1);
  });

  it("the saved session is removed, so no tab of the last session is restored", () => {
    const p = profile();
    mkdirSync(join(p, "Default/Sessions"), { recursive: true });
    writeFileSync(join(p, "Default/Sessions/Session_1"), "tabs");
    keepSessionCookies(p);
    expect(existsSync(join(p, "Default/Sessions"))).toBe(false);
  });

  it("a profile it can't write is left alone (Chromium starts as before)", () => {
    expect(() => keepSessionCookies("/proc/nonexistent-profile")).not.toThrow();
  });
});
