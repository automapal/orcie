import { chmodSync, symlinkSync, writeFileSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "orcie-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe("credential store", () => {
  it("stores one file per credential with mode 600 in 700 directories", () => {
    const d = tmp(); const c = openFileCredentials(d, "default");
    c.put("provider", "claude", "tok-a"); c.put("connector", "svc", "tok-b");
    expect(c.get("provider", "claude")).toBe("tok-a");
    expect(c.get("connector", "svc")).toBe("tok-b");
    expect(c.get("provider", "svc")).toBeUndefined(); // kinds are separate
    const f = join(d, "credentials", "default", "provider", "claude");
    expect(statSync(f).mode & 0o777).toBe(0o600);
    expect(statSync(join(d, "credentials", "default", "provider")).mode & 0o777).toBe(0o700);
    expect(readdirSync(join(d, "credentials", "default", "provider"))).toEqual(["claude"]);
  });
  it("overwrites, lists and removes", () => {
    const c = openFileCredentials(tmp(), "default");
    c.put("provider", "b", "1"); c.put("provider", "a", "1"); c.put("provider", "a", "2");
    expect(c.get("provider", "a")).toBe("2");
    expect(c.list("provider")).toEqual(["a", "b"]);
    expect(c.remove("provider", "a")).toBe(true);
    expect(c.remove("provider", "a")).toBe(false);
    expect(c.list("provider")).toEqual(["b"]);
  });
  it("keeps workspaces apart", () => {
    const d = tmp(); openFileCredentials(d, "w1").put("provider", "p", "x");
    expect(openFileCredentials(d, "w2").get("provider", "p")).toBeUndefined();
    expect(() => openFileCredentials(d, "../w")).toThrow();
  });
  it("rejects names that could escape the folder", () => {
    const c = openFileCredentials(tmp(), "default");
    for (const n of ["../x", "a/b", "", ".", ".."]) expect(() => c.put("provider", n, "x")).toThrow();
  });
  it("accepts only the fixed kinds, so a crafted kind cannot escape the folder", () => {
    const d = tmp(); const c = openFileCredentials(d, "default"); const bad = "../../x" as any;
    expect(() => c.put(bad, "n", "s")).toThrow(/kind/);
    expect(() => c.get(bad, "n")).toThrow(/kind/);
    expect(() => c.remove(bad, "n")).toThrow(/kind/);
    expect(() => c.list(bad)).toThrow(/kind/);
    expect(() => c.put("other" as any, "n", "s")).toThrow(/kind/);
  });
  it("refuses a symlink in place of a credential file", () => {
    const d = tmp(); const c = openFileCredentials(d, "default");
    c.put("provider", "real", "x");
    const outside = join(d, "outside"); writeFileSync(outside, "secret", { mode: 0o600 });
    symlinkSync(outside, join(d, "credentials", "default", "provider", "link"));
    expect(() => c.get("provider", "link")).toThrow(/regular file/);
  });
  it("refuses to read a file whose mode was loosened", () => {
    const d = tmp(); const c = openFileCredentials(d, "default");
    c.put("provider", "p", "x");
    chmodSync(join(d, "credentials", "default", "provider", "p"), 0o644);
    expect(() => c.get("provider", "p")).toThrow(/permissions/);
  });
  it("reads never write: list, get and remove on a bare data dir leave no credentials folder", () => {
    const d = tmp(); const c = openFileCredentials(d, "default");
    expect(c.list("provider")).toEqual([]); expect(c.get("provider", "claude")).toBeUndefined(); c.remove("provider", "claude");
    expect(readdirSync(d)).toEqual([]);
    c.put("provider", "claude", "x"); expect(c.list("provider")).toEqual(["claude"]);
    expect((statSync(join(d, "credentials", "default", "provider")).mode & 0o777)).toBe(0o700);
  });
  it("reads never change modes: list, get and remove leave existing dir modes alone", () => {
    const d = tmp(); const c = openFileCredentials(d, "default");
    c.put("provider", "claude", "x");
    const dirs = [join(d, "credentials"), join(d, "credentials", "default"), join(d, "credentials", "default", "provider")];
    for (const p of dirs) chmodSync(p, 0o750);
    expect(c.list("provider")).toEqual(["claude"]); c.get("provider", "claude"); c.remove("provider", "nope");
    for (const p of dirs) expect(statSync(p).mode & 0o777).toBe(0o750);
  });
});
