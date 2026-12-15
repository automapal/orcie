// Windows audit N8 (Docker's mount sources in any of its spellings) and N9 (one namespace whatever the path's case).
import { describe, it, expect } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dockerMountKey } from "../src/adapters/platform.js";
import { namespaceFor } from "../src/cli/ops.js";

describe("dockerMountKey (N8)", () => {
  it("Windows: every form Docker reports for one folder is the same key", () => {
    const forms = ["C:\\Users\\Ann\\AppData\\Local\\Orcie\\data", "C:/Users/Ann/AppData/Local/Orcie/data", "/c/Users/Ann/AppData/Local/Orcie/data",
      "/mnt/host/c/Users/Ann/AppData/Local/Orcie/data", "/run/desktop/mnt/host/c/Users/Ann/AppData/Local/Orcie/data",
      "/host_mnt/c/Users/Ann/AppData/Local/Orcie/data", "c:\\users\\ann\\appdata\\local\\orcie\\data\\"];
    for (const f of forms) expect(dockerMountKey(f, "win32"), f).toBe("c:/users/ann/appdata/local/orcie/data");
  });
  it("Windows: another drive or folder stays different, and a bare drive is its root", () => {
    expect(dockerMountKey("D:\\Users\\Ann", "win32")).toBe("d:/users/ann");
    expect(dockerMountKey("/run/desktop/mnt/host/d/x", "win32")).toBe("d:/x");
    expect(dockerMountKey("C:\\", "win32")).toBe("c:/");
    expect(dockerMountKey("/c", "win32")).toBe("c:/");
    expect(dockerMountKey("C:\\Users\\Ann2", "win32")).not.toBe(dockerMountKey("C:\\Users\\Ann", "win32"));
  });
  it("macOS and Linux: unchanged apart from a trailing slash; /c is a folder there, not a drive", () => {
    expect(dockerMountKey("/c/Users/Ann/", "linux")).toBe("/c/Users/Ann");
    expect(dockerMountKey("/Users/Ann/Data", "darwin")).toBe("/Users/Ann/Data");
    expect(dockerMountKey("/", "linux")).toBe("/");
  });
});

describe("namespaceFor (N9)", () => {
  it("Windows: the same folder in another case is the same namespace; elsewhere case still counts", () => {
    const d = mkdtempSync(join(tmpdir(), "orcie-ns-"));
    expect(namespaceFor(join(d, "Data"), "win32")).toBe(namespaceFor(join(d, "data"), "win32"));
    expect(namespaceFor(join(d, "Data"), "linux")).not.toBe(namespaceFor(join(d, "data"), "linux"));
    expect(namespaceFor(join(d, "data"), "linux")).toBe(namespaceFor(join(d, "data")));
  });
});
