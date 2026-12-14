// D97(a): the instance's own TLS key file. Author: automapal-backend-dev-2.
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeyPairSync } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { ensureInstanceTlsKey, TLS_KEY_FILE } from "../src/adapters/instance-tls-key.js";

let dir: string | undefined;
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = undefined; });
const fresh = () => (dir = mkdtempSync(join(tmpdir(), "d97a-key-")));

describe("the instance's TLS key", () => {
  it("makes an ECDSA P-256 key, mode 600, and returns the same one after a restart", () => {
    const d = fresh();
    const a = ensureInstanceTlsKey(d);
    expect(a.created).toBe(true);
    expect(a.key.asymmetricKeyType).toBe("ec");
    expect(a.key.asymmetricKeyDetails?.namedCurve).toBe("prime256v1");
    expect(statSync(join(d, TLS_KEY_FILE)).mode & 0o777).toBe(0o600);
    const b = ensureInstanceTlsKey(d);
    expect([b.created, b.pem]).toEqual([false, a.pem]);
  });
  it("tightens a file others can read to 600, and keeps its key", () => {
    const d = fresh();
    const a = ensureInstanceTlsKey(d);
    chmodSync(join(d, TLS_KEY_FILE), 0o644);
    expect(ensureInstanceTlsKey(d).pem).toBe(a.pem);
    expect(statSync(join(d, TLS_KEY_FILE)).mode & 0o777).toBe(0o600);
  });
  it("refuses a file that isn't a P-256 key instead of replacing it", () => {
    const d = fresh();
    writeFileSync(join(d, TLS_KEY_FILE), "garbage", { mode: 0o600 });
    expect(() => ensureInstanceTlsKey(d)).toThrow(/not a private key/);
    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }) as string;
    writeFileSync(join(d, TLS_KEY_FILE), rsa, { mode: 0o600 });
    expect(() => ensureInstanceTlsKey(d)).toThrow(/not an ECDSA P-256/);
    expect(readFileSync(join(d, TLS_KEY_FILE), "utf8")).toBe(rsa);
  });
});
