// Windows audit N10: the backup's tar on Windows is System32's bsdtar by full path, never a GNU tar from the PATH.
import { describe, it, expect } from "vitest";
import { tarCommand } from "../../src/adapters/platform.js";

describe("tarCommand (N10)", () => {
  it("macOS and Linux keep tar from the PATH", () => {
    expect(tarCommand("linux", {})).toBe("tar");
    expect(tarCommand("darwin", { SystemRoot: "C:\\Windows" })).toBe("tar");
  });
  it("Windows: %SystemRoot%\\System32\\tar.exe, whatever the PATH holds", () => {
    expect(tarCommand("win32", { SystemRoot: "C:\\Windows", PATH: "C:\\Program Files\\Git\\usr\\bin;C:\\Windows\\System32" })).toBe("C:\\Windows\\System32\\tar.exe");
    expect(tarCommand("win32", { SYSTEMROOT: "D:\\WINDOWS" })).toBe("D:\\WINDOWS\\System32\\tar.exe");
  });
  it("Windows: no tar without an absolute SystemRoot (the backup then fails, it never runs another tar)", () => {
    expect(tarCommand("win32", {})).toBeUndefined();
    expect(tarCommand("win32", { SystemRoot: "Windows" })).toBeUndefined();
  });
});
