// Windows audit B1: private files by mode on POSIX and by ACL (read as SDDL, by SID) on Windows, run here with a fake Windows.
import { mkdtempSync, rmSync, statSync, writeFileSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { daclIsPrivate, isPrivate, makePrivate, parseDacl, type Platform } from "../../src/adapters/platform.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";

const ME = "S-1-5-21-1111111111-2222222222-3333333333-1001";
const OWNER_ONLY = `O:${ME}G:${ME}D:PAI(A;;FA;;;${ME})(A;;FA;;;SY)(A;;FA;;;BA)`;

function fakeWindows(sddl: () => string) {
  const calls: Array<{ cmd: string; args: readonly string[]; env?: Record<string, string> }> = [];
  const p: Platform = {
    os: "win32", env: {},
    run: (cmd, args, env) => {
      calls.push({ cmd, args, ...(env ? { env } : {}) });
      if (cmd === "whoami") return `"desktop-1\\\\ann","${ME}"\r\n`;
      if (cmd === "powershell.exe") return sddl() + "\r\n";
      if (cmd === "icacls") return "processed 1 file\r\n";
      throw new Error(`unexpected ${cmd}`);
    },
  };
  return { p, calls };
}

let dir = "";
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "orcie-plat-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("B1 daclIsPrivate (SIDs, so a German or Japanese Windows reads the same)", () => {
  it("owner, this user, SYSTEM and Administrators only: private", () => {
    expect(daclIsPrivate(OWNER_ONLY, ME)).toBe(true);
    expect(daclIsPrivate(`O:BAD:P(A;;FA;;;BA)(A;;FA;;;S-1-5-18)(A;;0x1200a9;;;${ME})`, ME)).toBe(true);
  });
  it("Everyone, Users or Authenticated Users with any right: not private, by abbreviation or by SID", () => {
    for (const other of ["WD", "S-1-1-0", "BU", "S-1-5-32-545", "AU", "S-1-5-11"]) {
      expect([other, daclIsPrivate(`${OWNER_ONLY}(A;;FR;;;${other})`, ME)]).toEqual([other, false]);
      expect([other, daclIsPrivate(`${OWNER_ONLY}(A;ID;0x1200a9;;;${other})`, ME)]).toEqual([other, false]);
    }
  });
  it("another user, an inherited entry for another group, or an object ACE for another SID: not private", () => {
    expect(daclIsPrivate(`${OWNER_ONLY}(A;;FA;;;S-1-5-21-9-9-9-1002)`, ME)).toBe(false);
    expect(daclIsPrivate(`${OWNER_ONLY}(OA;;FA;x;;S-1-5-21-9-9-9-1002)`, ME)).toBe(false);
  });
  it("a file owned by another user, or with no owner, isn't private even with an owner-only ACL (QA)", () => {
    const other = "S-1-5-21-9-9-9-1002";
    expect(daclIsPrivate(`O:${other}D:PAI(A;;FA;;;${other})(A;;FA;;;SY)`, ME)).toBe(false);
    expect(daclIsPrivate(`O:WDD:PAI(A;;FA;;;SY)`, ME)).toBe(false);
    expect(daclIsPrivate(`D:PAI(A;;FA;;;SY)`, ME)).toBe(false);
    expect(daclIsPrivate(`O:BAD:PAI(A;;FA;;;BA)(A;;FA;;;${ME})`, ME)).toBe(true);
  });
  it("deny entries don't make a file less private", () => {
    expect(daclIsPrivate(`${OWNER_ONLY}(D;;FA;;;WD)`, ME)).toBe(true);
  });
  it("no DACL, NO_ACCESS_CONTROL or an unreadable one: not private", () => {
    expect(daclIsPrivate(`O:${ME}G:${ME}`, ME)).toBe(false);
    expect(daclIsPrivate(`O:${ME}D:NO_ACCESS_CONTROL`, ME)).toBe(false);
    expect(daclIsPrivate(`O:${ME}D:P(A;;FA)`, ME)).toBe(false);
    expect(parseDacl("garbage")).toBeUndefined();
  });
});

describe("B1 isPrivate and makePrivate", () => {
  it("POSIX: by mode bits", () => {
    const f = join(dir, "f"); writeFileSync(f, "x"); chmodSync(f, 0o600);
    const posix: Platform = { os: "linux", env: {}, run: () => { throw new Error("no process on POSIX"); } };
    expect(isPrivate(f, posix)).toBe(true);
    chmodSync(f, 0o640); expect(isPrivate(f, posix)).toBe(false);
    makePrivate(f, posix); expect(statSync(f).mode & 0o777).toBe(0o600);
  });
  it("Windows: reads the ACL with the path in an environment variable, never in the command", () => {
    const f = join(dir, "a b&c"); writeFileSync(f, "x");
    const w = fakeWindows(() => OWNER_ONLY);
    expect(isPrivate(f, w.p)).toBe(true);
    const ps = w.calls.find((c) => c.cmd === "powershell.exe")!;
    expect(ps.env).toEqual({ ORCIE_ACL_PATH: f });
    expect(ps.args.join(" ")).not.toContain(f);
  });
  it("Windows: a readable-by-Users file is refused, and a failed ACL read counts as not private", () => {
    const f = join(dir, "g"); writeFileSync(f, "x");
    expect(isPrivate(f, fakeWindows(() => `${OWNER_ONLY}(A;ID;FR;;;BU)`).p)).toBe(false);
    const h = join(dir, "h"); writeFileSync(h, "x");
    const broken: Platform = { os: "win32", env: {}, run: (c) => { if (c === "whoami") return `"x\\\\y","${ME}"`; throw new Error("powershell failed"); } };
    expect(isPrivate(h, broken)).toBe(false);
  });
  it("Windows: makePrivate drops inheritance, grants this user only and removes the broad groups", () => {
    const f = join(dir, "k"); writeFileSync(f, "x");
    const w = fakeWindows(() => OWNER_ONLY);
    makePrivate(f, w.p);
    const ic = w.calls.filter((c) => c.cmd === "icacls").map((c) => c.args);
    expect(ic[0]).toEqual([f, "/inheritance:r", "/grant:r", `*${ME}:F`, "/Q"]);
    expect(ic[1]).toEqual([f, "/remove:g", "*S-1-1-0", "*S-1-5-32-545", "*S-1-5-11", "/Q"]);
    makePrivate(dir, w.p, { dir: true });
    expect(w.calls.filter((c) => c.cmd === "icacls").at(-2)!.args).toContain(`*${ME}:(OI)(CI)F`);
  });
});

describe("B1 the credential store on Windows", () => {
  it("saves and reads back when the ACL is this user's, and refuses a file others can read", () => {
    let sddl = OWNER_ONLY;
    const w = fakeWindows(() => sddl);
    const c = openFileCredentials(dir, "ws1", w.p);
    c.put("provider", "claude", "secret-1");
    expect(c.get("provider", "claude")).toBe("secret-1");
    sddl = `${OWNER_ONLY}(A;;FR;;;WD)`;
    writeFileSync(join(dir, "credentials", "ws1", "provider", "claude"), "secret-two"); // a new write (another size), so the cached ACL answer no longer applies
    expect(() => c.get("provider", "claude")).toThrow("permissions too open");
  });
});
