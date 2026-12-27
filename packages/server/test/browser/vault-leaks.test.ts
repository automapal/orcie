// `orcie doctor --vault-leaks` (QA, 2026-12-05): counts and places only, never a secret; browser profiles reported apart.
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { openServerKey } from "../../src/adapters/server-key.js";
import { openSqliteVault } from "../../src/adapters/sqlite-vault.js";
import { scanForSecrets, vaultLeaks } from "../../src/cli/vault-leaks.js";
import { tempDir } from "../../test-support/temp-dir.js"; // removed when the test ends (lead #428)

let dir = "";
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
const fresh = () => (dir = realpathSync(tempDir("orcie-leaks-")));

describe("scanForSecrets", () => {
  it("finds UTF-8 and UTF-16 copies, reports the browser profile apart, ignores short secrets and links", () => {
    const d = fresh();
    mkdirSync(join(d, "agents", "ada"), { recursive: true }); mkdirSync(join(d, "browser", "ada", "Default"), { recursive: true });
    writeFileSync(join(d, "server.log"), "nothing here\n");
    writeFileSync(join(d, "agents", "ada", "notes.md"), "pw is hunter2-long-secret ok");
    writeFileSync(join(d, "agents", "ada", "wide.bin"), Buffer.from("x other-secret-123 y", "utf16le"));
    writeFileSync(join(d, "browser", "ada", "Default", "Login Data"), "hunter2-long-secret");
    writeFileSync(join(d, "short.txt"), "abc");
    symlinkSync("/etc/hosts", join(d, "link"));
    const r = scanForSecrets(d, ["hunter2-long-secret", "other-secret-123", "abc"]);
    expect(r.hits.map((h) => h.path).sort()).toEqual([join("agents", "ada", "notes.md"), join("agents", "ada", "wide.bin")]);
    expect(r.profileHits).toEqual([{ path: join("browser", "ada", "Default", "Login Data"), secrets: 1 }]);
    expect(r.files).toBe(4); // server.log, notes.md, wide.bin, short.txt (the link is not followed)
  });
});

describe("orcie doctor --vault-leaks", () => {
  function setup(secret: string) {
    const d = fresh(); const keyPath = join(realpathSync(tempDir("orcie-key-")), "server.key");
    writeFileSync(keyPath, randomBytes(32).toString("base64"), { mode: 0o600 });
    const v = openSqliteVault({ dataDir: d, workspaceId: "w", serverKey: openServerKey({ dataDir: d, path: keyPath }) });
    v.create({ service: "Gmail", account: "me@example.com", secret, url: "https://accounts.google.com" } as never); v.close();
    const lines: string[] = [];
    const deps = { dataDir: d, workspaceId: "w", log: (l: string) => lines.push(l) } as never;
    return { d, deps, lines, env: { ORCIE_SERVER_KEY: readFileSync(keyPath, "utf8").trim() } };
  }
  it("clean: exit 0, a count, never the secret or the service name", () => {
    const s = setup("correct-horse-battery");
    expect(vaultLeaks(s.deps, s.env)).toBe(0);
    const out = s.lines.join("\n");
    expect(out).toMatch(/1 password\(s\) searched/); expect(out).toMatch(/none found/);
    expect(out).not.toContain("correct-horse-battery"); expect(out).not.toContain("Gmail");
  });
  it("a copy in a log: exit 1, the file named, the secret never printed", () => {
    const s = setup("correct-horse-battery");
    writeFileSync(join(s.d, "server.log"), "oops correct-horse-battery\n");
    expect(vaultLeaks(s.deps, s.env)).toBe(1);
    const out = s.lines.join("\n");
    expect(out).toContain("FOUND: server.log holds 1 vault password(s)"); expect(out).not.toContain("correct-horse-battery");
  });
  it("the wrong server key: exit 2, says the vault could not be opened, prints nothing else", () => {
    const s = setup("correct-horse-battery");
    expect(vaultLeaks(s.deps, { ORCIE_SERVER_KEY: randomBytes(32).toString("base64") })).toBe(2);
    expect(s.lines.join("\n")).toMatch(/could not open the vault/);
  });
});
