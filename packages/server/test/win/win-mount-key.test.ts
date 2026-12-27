// Windows audit N8 (Docker's mount sources in any of its spellings) and N9 (one namespace whatever the path's case).
import { describe, it, expect } from "vitest";
import { join } from "node:path";
import { dockerMountKey } from "../../src/adapters/platform.js";
import { namespaceFor } from "../../src/cli/ops.js";
import { tempDir } from "../../test-support/temp-dir.js"; // removed when the test ends (lead #428)

describe("dockerMountKey (N8)", () => {
  it("Windows: every form Docker reports for one folder is the same key", () => {
    const forms = ["C:\\Work\\Box\\Orcie\\data", "C:/Work/Box/Orcie/data", "/c/Work/Box/Orcie/data",
      "/mnt/host/c/Work/Box/Orcie/data", "/run/desktop/mnt/host/c/Work/Box/Orcie/data",
      "/host_mnt/c/Work/Box/Orcie/data", "c:\\work\\box\\orcie\\data\\"];
    for (const f of forms) expect(dockerMountKey(f, "win32"), f).toBe("c:/work/box/orcie/data");
  });
  it("Windows: another drive or folder stays different, and a bare drive is its root", () => {
    expect(dockerMountKey("D:\\Work\\Box", "win32")).toBe("d:/work/box");
    expect(dockerMountKey("/run/desktop/mnt/host/d/x", "win32")).toBe("d:/x");
    expect(dockerMountKey("C:\\", "win32")).toBe("c:/");
    expect(dockerMountKey("/c", "win32")).toBe("c:/");
    expect(dockerMountKey("C:\\Work\\Box2", "win32")).not.toBe(dockerMountKey("C:\\Work\\Box", "win32"));
  });
  it("macOS and Linux: unchanged apart from a trailing slash; /c is a folder there, not a drive", () => {
    expect(dockerMountKey("/c/Work/Box/", "linux")).toBe("/c/Work/Box");
    expect(dockerMountKey("/Work/Box/Data", "darwin")).toBe("/Work/Box/Data");
    expect(dockerMountKey("/", "linux")).toBe("/");
  });
});

describe("namespaceFor (N9)", () => {
  it("Windows: the same folder in another case is the same namespace; elsewhere case still counts", () => {
    const d = tempDir("orcie-ns-");
    expect(namespaceFor(join(d, "Data"), "win32")).toBe(namespaceFor(join(d, "data"), "win32"));
    expect(namespaceFor(join(d, "Data"), "linux")).not.toBe(namespaceFor(join(d, "data"), "linux"));
    expect(namespaceFor(join(d, "data"), "linux")).toBe(namespaceFor(join(d, "data")));
  });
});
