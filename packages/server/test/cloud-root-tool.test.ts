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
  it("init, then sign-list: the instance's own check accepts the list, versions go 1, 2", () => {
    const d = fresh();
    const i = run(d, "init");
    expect(i.status).toBe(0);
    const x = /public key \(pin this in the release\): (\S+)/.exec(i.stdout)![1]!;
    expect(i.stdout).not.toContain("PRIVATE");
    expect(readFileSync(join(d, "cloud", "root.key"), "utf8")).toContain("PRIVATE KEY");
    expect(run(d, "public").stdout.trim()).toBe(x);
    const root = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x }, format: "jwk" });
    const f = join(d, "keys.json");
    writeFileSync(f, JSON.stringify([{ kid: "k1", x: sk(), exp: now() + 7 * 86400 }, { kid: "k2", x: sk(), exp: now() + 3600 }]));
    for (const v of [1, 2]) {
      const s = run(d, "sign-list", f);
      expect(s.status).toBe(0);
      const r = verifyKeyList(s.stdout.trim(), root, now());
      expect(r.ok && r.value.version).toBe(v);
      expect(r.ok && r.value.keys.map((k) => k.kid)).toEqual(["k1", "k2"]);
    }
  });

  it("refuses a second init, lists the instance would refuse, and an unsafe key file", () => {
    const d = fresh();
    expect(run(d, "init").status).toBe(0);
    expect(run(d, "init").status).toBe(1);
    const f = join(d, "keys.json");
    const bad = [
      [{ kid: "k1", x: sk(), exp: now() + 9 * 86400 }], // more than 8 days
      [{ kid: "k1", x: sk(), exp: now() - 1 }], // expired
      [{ kid: "k1", x: "short", exp: now() + 60 }], // not a key
      [{ kid: "k1", x: sk(), exp: now() + 60 }, { kid: "k1", x: sk(), exp: now() + 60 }], // repeated kid
      [{ kid: "k1", x: sk(), exp: now() + 60, d: "private?" }], // extra field
      [],
    ];
    for (const b of bad) { writeFileSync(f, JSON.stringify(b)); expect(run(d, "sign-list", f).status).toBe(1); }
    chmodSync(join(d, "cloud", "root.key"), 0o644);
    writeFileSync(f, JSON.stringify([{ kid: "k1", x: sk(), exp: now() + 60 }]));
    const s = run(d, "sign-list", f);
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
