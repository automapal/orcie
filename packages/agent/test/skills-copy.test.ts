// #855 [automapal-orcie-be]: the snapshot copy the Codex and Gemini runners make in their own home before every start.
import { describe, expect, it } from "vitest";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { copyTurnSkills, removeTree } from "../src/skills-copy.js";
import { snapshot } from "./skills-snapshot.js";

describe("copyTurnSkills (#855)", () => {
  it("copies only the turn's skills, read-only, without hooks, .mcp.json or links", () => {
    const src = snapshot(), dest = join(mkdtempSync(join(tmpdir(), "dest-")), "skills");
    expect(copyTurnSkills(dest, ["notes", "missing"], src)).toBe(1);
    expect(readFileSync(join(dest, "notes", "SKILL.md"), "utf8")).toContain("MARK-notes");
    expect(readFileSync(join(dest, "notes", "ref", "more.md"), "utf8")).toBe("more");
    expect(existsSync(join(dest, "pdf-tools"))).toBe(false);
    for (const n of ["hooks", "hooks.json", ".mcp.json", "link.md"]) expect(existsSync(join(dest, "notes", n)), n).toBe(false);
    expect(lstatSync(join(dest, "notes", "SKILL.md")).mode & 0o777).toBe(0o400);
    expect(lstatSync(join(dest, "notes")).mode & 0o777).toBe(0o500);
    expect(lstatSync(join(dest, "notes", "ref")).mode & 0o777).toBe(0o500);
  });
  it("removes whatever was there first (an earlier read-only copy, a planted skill), and leaves nothing without skills", () => {
    const src = snapshot(), dest = join(mkdtempSync(join(tmpdir(), "dest-")), "skills");
    copyTurnSkills(dest, ["notes", "pdf-tools"], src);
    copyTurnSkills(dest, ["pdf-tools"], src); // over a 0500 copy
    expect(existsSync(join(dest, "notes"))).toBe(false);
    expect(existsSync(join(dest, "pdf-tools", "SKILL.md"))).toBe(true);
    mkdirSync(join(dest, "..", "skills", "planted"), { recursive: true });
    expect(copyTurnSkills(dest, [], src)).toBe(0);
    expect(existsSync(dest)).toBe(false);
    copyTurnSkills(dest, ["notes"], src);
    expect(copyTurnSkills(dest, undefined, src)).toBe(0);
    expect(existsSync(dest)).toBe(false);
  });
  it("refuses a malformed list and never follows a link when removing", () => {
    const src = snapshot(), d = mkdtempSync(join(tmpdir(), "dest-"));
    expect(() => copyTurnSkills(join(d, "skills"), ["../x"], src)).toThrow(/invalid skills/);
    const outside = mkdtempSync(join(tmpdir(), "outside-"));
    writeFileSync(join(outside, "keep"), "x");
    symlinkSync(outside, join(d, "skills"));
    removeTree(join(d, "skills"));
    expect(existsSync(join(d, "skills"))).toBe(false);
    expect(existsSync(join(outside, "keep"))).toBe(true);
  });
});
