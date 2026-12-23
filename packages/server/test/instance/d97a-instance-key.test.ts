// D97(a): the instance's own TLS key file. Author: automapal-backend-dev-2.
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeyPairSync } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { defaultTlsKeyPath, ensureInstanceTlsKey, TLS_KEY_FILE } from "../../src/adapters/instance-tls-key.js";

let dir: string | undefined;
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = undefined; });
const fresh = () => (dir = mkdtempSync(join(tmpdir(), "d97a-key-")));
// the key lives in a config folder next to (not inside) the data folder
const at = (d: string) => ({ dataDir: join(d, "data"), path: join(d, "config", TLS_KEY_FILE) });

describe("the instance's TLS key", () => {
  it("makes an ECDSA P-256 key, mode 600, and returns the same one after a restart", () => {
    const d = fresh();
    const a = ensureInstanceTlsKey(at(d));
    expect(a.created).toBe(true);
    expect(a.key.asymmetricKeyType).toBe("ec");
    expect(a.key.asymmetricKeyDetails?.namedCurve).toBe("prime256v1");
    expect(statSync(join(d, "config", TLS_KEY_FILE)).mode & 0o777).toBe(0o600);
    const b = ensureInstanceTlsKey(at(d));
    expect([b.created, b.pem]).toEqual([false, a.pem]);
  });
  it("tightens a file others can read to 600, and keeps its key", () => {
    const d = fresh();
    const a = ensureInstanceTlsKey(at(d));
    chmodSync(join(d, "config", TLS_KEY_FILE), 0o644);
    expect(ensureInstanceTlsKey(at(d)).pem).toBe(a.pem);
    expect(statSync(join(d, "config", TLS_KEY_FILE)).mode & 0o777).toBe(0o600);
  });
  it("refuses a file that isn't a P-256 key instead of replacing it", () => {
    const d = fresh();
    mkdirSync(join(d, "config")); writeFileSync(join(d, "config", TLS_KEY_FILE), "garbage", { mode: 0o600 });
    expect(() => ensureInstanceTlsKey(at(d))).toThrow(/not a private key/);
    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }) as string;
    writeFileSync(join(d, "config", TLS_KEY_FILE), rsa, { mode: 0o600 });
    expect(() => ensureInstanceTlsKey(at(d))).toThrow(/not an ECDSA P-256/);
    expect(readFileSync(join(d, "config", TLS_KEY_FILE), "utf8")).toBe(rsa);
  });
  it("refuses a key path inside the data folder or the repository, and defaults beside server.key", () => {
    const d = fresh();
    expect(() => ensureInstanceTlsKey({ dataDir: d, path: join(d, TLS_KEY_FILE) })).toThrow(/outside the data folder/);
    expect(() => ensureInstanceTlsKey({ dataDir: join(d, "x"), repoDir: d, path: join(d, "sub", TLS_KEY_FILE) })).toThrow(/outside the repository folder/);
    expect(defaultTlsKeyPath({ XDG_CONFIG_HOME: "/var/lib/orcie/config" })).toBe("/var/lib/orcie/config/automapal-orcie/instance-tls.key");
  });
});
