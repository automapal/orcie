import { describe, expect, it } from "vitest";
import { DESKTOP_LIMITS, DESKTOP_READ_TOOLS, DESKTOP_TOOL_NAMES, pointInScreen, validKeys } from "../src/index.js";

describe("D127 desktop contract", () => {
  it("points must be integers inside the 1280x800 screen", () => {
    expect(pointInScreen({ x: 0, y: 0 })).toBe(true);
    expect(pointInScreen({ x: 1279, y: 799 })).toBe(true);
    for (const p of [{ x: 1280, y: 0 }, { x: 0, y: 800 }, { x: -1, y: 5 }, { x: 1.5, y: 2 }, { x: NaN, y: 1 }]) expect(pointInScreen(p)).toBe(false);
  });
  it("key chords: named keys only, at most keysMax in a row", () => {
    for (const k of ["Return", "ctrl+shift+t", "alt+F4", "a b c", "Page_Down"]) expect(validKeys(k)).toBe(true);
    for (const k of ["", "ctrl+;", "$(id)", "a;b", "ctrl+alt+shift+super+a+b", "a b c d e f g h i", 7, "XF86Eject"]) expect(validKeys(k)).toBe(false);
  });
  it("reads are a subset of the tools", () => {
    for (const t of DESKTOP_READ_TOOLS) expect(DESKTOP_TOOL_NAMES).toContain(t);
    expect(DESKTOP_LIMITS.width).toBe(1280);
  });
});
