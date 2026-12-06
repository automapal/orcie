// tools/cloud-root.mjs (D70, operations): the list it signs passes the instance's own check (verifyKeyList), versions only
// go up, bad lists are refused, the private key never reaches stdout, and an unsafe key file or place is refused.
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { generateKeyPairSync, createPublicKey } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { verifyKeyList } from "../src/domain/cloud-signin.js";

const TOOL = resolve(__dirname, "../../../tools/cloud-root.mjs");
let dir = "";
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });
const fresh = () => (dir = realpathSync(mkdtempSync(join(tmpdir(), "orcie-root-"))));
const run = (d: string, ...args: string[]) => spawnSync(process.execPath, [TOOL, ...args], { env: { ...process.env, ORCIE_CLOUD_ROOT_DIR: join(d, "cloud") }, encoding: "utf8" });
const now = () => Math.floor(Date.now() / 1000);
const sk = () => createPublicKey(generateKeyPairSync("ed25519").privateKey).export({ format: "jwk" }).x as string;

describe("tools/cloud-root.mjs", () => {
  const keysAhead = (n: number, leaked?: string) => Array.from({ length: n }, (_, i) => ({ kid: i === 0 && leaked ? leaked : `k${i}`, x: sk(), exp: now() + (i + 1) * 4 * 86400 - 60 })); // a new key every 4 days, each live 7: two overlap
  const parse = (out: string) => JSON.parse(out) as { iat: number; version: number; token: string }[];

  it("init, then sign-lists: 29 daily lists, each passing the instance's own check at its iat, versions only going up", () => {
    const d = fresh();
    const i = run(d, "init");
    expect(i.status).toBe(0);
    const x = /public key \(pin this in the release\): (\S+)/.exec(i.stdout)![1]!;
    expect(i.stdout).not.toContain("PRIVATE");
    expect(readFileSync(join(d, "cloud", "root.key"), "utf8")).toContain("PRIVATE KEY");
    expect(run(d, "public").stdout.trim()).toBe(x);
    const root = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x }, format: "jwk" });
    const f = join(d, "keys.json");
    writeFileSync(f, JSON.stringify(keysAhead(10)));
    const s = run(d, "sign-lists", f);
    expect(s.status).toBe(0);
    expect(s.stdout).not.toContain("PRIVATE");
    const lists = parse(s.stdout);
    expect(lists).toHaveLength(29);
    const v0 = lists[0]!.version;
    expect(v0).toBeGreaterThanOrEqual(now() * 100 - 6000); // from the signing time, not a counter
    expect(lists.map((l) => l.version)).toEqual(Array.from({ length: 29 }, (_, k) => v0 + k));
    for (const l of lists) {
      const r = verifyKeyList(l.token, root, l.iat);
      expect(r.ok).toBe(true);
      // An instance refuses a list from the future (iat ahead of its clock): only the current one can be served.
      if (l.iat > now() + 60) expect(verifyKeyList(l.token, root, now()).ok).toBe(false);
    }
  });

  it("revoking a key: a run without it outranks every pre-signed list that still holds it (QA)", () => {
    const d = fresh();
    expect(run(d, "init").status).toBe(0);
    const f = join(d, "keys.json");
    const keys = keysAhead(10, "leaked");
    writeFileSync(f, JSON.stringify(keys));
    const before = parse(run(d, "sign-lists", f).stdout);
    writeFileSync(f, JSON.stringify(keys.filter((k) => k.kid !== "leaked")));
    const after = parse(run(d, "sign-lists", f).stdout);
    const highestBefore = Math.max(...before.map((l) => l.version));
    expect(Math.min(...after.map((l) => l.version))).toBeGreaterThan(highestBefore);
    for (const l of after) expect(Buffer.from(l.token.split(".")[1]!, "base64url").toString()).not.toContain('"leaked"');
    // A Mac restored without its state file still outranks what it signed before (versions come from the time).
    rmSync(join(d, "cloud", "root.version"));
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1100); // a later run: versions step 100 per second
    const restored = parse(run(d, "sign-lists", f).stdout);
    expect(Math.min(...restored.map((l) => l.version))).toBeGreaterThan(Math.max(...before.map((l) => l.version)));
  });

  it("refuses a second init, bad key files and lists the instance would refuse, and an unsafe key file", () => {
    const d = fresh();
    expect(run(d, "init").status).toBe(0);
    expect(run(d, "init").status).toBe(1);
    const f = join(d, "keys.json");
    const bad = [
      [{ kid: "k1", x: sk(), exp: now() + 2 * 86400 }], // no key live for days 2 to 28
      [{ kid: "k1", x: "short", exp: now() + 60 }],
      [{ kid: "k1", x: sk(), exp: now() + 60 }, { kid: "k1", x: sk(), exp: now() + 60 }],
      [{ kid: "k1", x: sk(), exp: now() + 60, d: "private?" }],
      [],
    ];
    for (const b of bad) { writeFileSync(f, JSON.stringify(b)); expect(run(d, "sign-lists", f).status).toBe(1); }
    expect(run(d, "sign-lists", f, "--days", "99").status).toBe(1);
    chmodSync(join(d, "cloud", "root.key"), 0o644);
    writeFileSync(f, JSON.stringify(keysAhead(10)));
    const s = run(d, "sign-lists", f);
    expect(s.status).toBe(1);
    expect(s.stderr).toMatch(/mode 600/);
  });

  it("refuses a key folder inside a git repository", () => {
    const d = fresh();
    execFileSync("git", ["init", "-q", d]);
    mkdirSync(join(d, "cloud"));
    const i = run(d, "init");
    expect(i.status).toBe(1);
    expect(i.stderr).toMatch(/inside the git repository/);
  });
});
