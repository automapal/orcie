// D97(a): the certificate source the tunnel client takes. Author: automapal-backend-dev-2.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { instanceCertSource, TLS_CERT_FILE } from "../../src/adapters/instance-tls-cert.js";
import { TLS_KEY_FILE } from "../../src/adapters/instance-tls-key.js";

let dir: string | undefined;
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = undefined; });
const ssl = (...a: string[]) => execFileSync("openssl", a, { cwd: dir, stdio: "pipe" });
function make(days: string, keyFile = TLS_KEY_FILE, certFile = TLS_CERT_FILE) {
  ssl("ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", "k.pem");
  ssl("pkcs8", "-topk8", "-nocrypt", "-in", "k.pem", "-out", keyFile);
  ssl("req", "-x509", "-key", keyFile, "-subj", "/CN=ann.orcie.automapal.com", "-days", days, "-out", certFile);
}
let hasOpenssl = true;
try { execFileSync("openssl", ["version"]); } catch { hasOpenssl = false; }

describe.skipIf(!hasOpenssl)("the instance's certificate source", () => {
  it("is undefined with no certificate, so no passthrough", () => {
    dir = mkdtempSync(join(tmpdir(), "d97a-cert-"));
    expect(instanceCertSource(dir)()).toBeUndefined();
  });
  it("returns a valid certificate that matches the key, re-read each time", () => {
    dir = mkdtempSync(join(tmpdir(), "d97a-cert-")); make("2");
    const src = instanceCertSource(dir);
    expect(src()?.cert).toBe(readFileSync(join(dir, TLS_CERT_FILE), "utf8"));
    const before = src()?.cert; make("2"); // a renewal
    expect(src()?.cert).not.toBe(before);
  });
  it("is undefined for a certificate that doesn't match the key, an expired one, a not-yet-valid one, and junk", () => {
    dir = mkdtempSync(join(tmpdir(), "d97a-cert-")); make("2");
    const good = readFileSync(join(dir, TLS_CERT_FILE), "utf8");
    ssl("ecparam", "-name", "prime256v1", "-genkey", "-noout", "-out", "other.pem");
    ssl("pkcs8", "-topk8", "-nocrypt", "-in", "other.pem", "-out", TLS_KEY_FILE); // a different key
    expect(instanceCertSource(dir)()).toBeUndefined();
    make("2");
    expect(instanceCertSource(dir, () => new Date(Date.now() + 5 * 86_400_000))()).toBeUndefined(); // expired by then
    expect(instanceCertSource(dir, () => new Date(Date.now() - 5 * 86_400_000))()).toBeUndefined(); // not valid yet
    writeFileSync(join(dir, TLS_CERT_FILE), "junk");
    expect(instanceCertSource(dir)()).toBeUndefined();
    void good;
  });
});
