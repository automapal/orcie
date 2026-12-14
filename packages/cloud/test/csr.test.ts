// D97(a) slice 3: the cloud's checks on a certificate request. Real requests made by openssl. Author: automapal-backend-dev-2.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkCsr } from "../src/csr.js";

let hasOpenssl = true;
try { execFileSync("openssl", ["version"]); } catch { hasOpenssl = false; }
const NAME = "ann.user.orcie.automapal.com";
let dir: string;
const ssl = (...a: string[]) => execFileSync("openssl", a, { cwd: dir, stdio: "pipe" });
function csr(o: { keyType?: "p256" | "p384" | "rsa1024" | "rsa2048"; san?: string | null; sha?: string; cn?: string }): string {
  const k = o.keyType ?? "p256", out = `k-${k}.pem`;
  if (k === "p256") ssl("genpkey", "-algorithm", "EC", "-pkeyopt", "ec_paramgen_curve:P-256", "-out", out);
  else if (k === "p384") ssl("genpkey", "-algorithm", "EC", "-pkeyopt", "ec_paramgen_curve:P-384", "-out", out);
  else ssl("genpkey", "-algorithm", "RSA", "-pkeyopt", `rsa_keygen_bits:${k === "rsa1024" ? 1024 : 2048}`, "-out", out);
  const san = o.san === undefined ? `DNS:${NAME}` : o.san;
  const args = ["req", "-new", "-key", out, "-subj", `/CN=${o.cn ?? NAME}`, `-${o.sha ?? "sha256"}`, "-out", "r.csr"];
  if (san) args.push("-addext", `subjectAltName=${san}`);
  ssl(...args);
  return readFileSync(join(dir, "r.csr"), "utf8");
}

describe.skipIf(!hasOpenssl)("checkCsr", () => {
  beforeAll(() => { dir = mkdtempSync(join(tmpdir(), "csr-")); });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("accepts a P-256 request and an RSA-2048 request whose only name is the instance's", () => {
    expect(checkCsr(csr({}), NAME).ok).toBe(true);
    expect(checkCsr(csr({ keyType: "rsa2048" }), NAME).ok).toBe(true);
    expect(checkCsr(csr({ sha: "sha384" }), NAME).ok).toBe(true);
  });
  it("refuses an extra name, another name, an IP, no name, and a name only in the subject", () => {
    for (const san of [`DNS:${NAME},DNS:evil.user.orcie.automapal.com`, "DNS:other.user.orcie.automapal.com", `DNS:*.user.orcie.automapal.com`, "IP:192.0.2.1", `DNS:${NAME},IP:192.0.2.1`, `email:a@b.example`, null]) {
      expect(checkCsr(csr({ san }), NAME), String(san)).toEqual({ ok: false, why: "bad_names" });
    }
    expect(checkCsr(csr({}), "bob.user.orcie.automapal.com")).toEqual({ ok: false, why: "bad_names" });
  });
  it("refuses a weak key (RSA 1024) and a curve that isn't P-256", () => {
    expect(checkCsr(csr({ keyType: "rsa1024" }), NAME)).toEqual({ ok: false, why: "weak_key" });
    expect(checkCsr(csr({ keyType: "p384" }), NAME)).toEqual({ ok: false, why: "weak_key" });
  });
  it("refuses a request whose signature doesn't verify, and junk", () => {
    const good = csr({});
    const der = Buffer.from(good.replace(/-----[A-Z ]+-----|\s/g, ""), "base64");
    der.writeUInt8(der[der.length - 5]! ^ 0xff, der.length - 5); // inside the signature
    const tampered = `-----BEGIN CERTIFICATE REQUEST-----\n${der.toString("base64")}\n-----END CERTIFICATE REQUEST-----\n`;
    expect(checkCsr(tampered, NAME)).toEqual({ ok: false, why: "bad_signature" });
    // the name changed after signing: the signature no longer covers it
    const swapped = Buffer.from(good.replace(/-----[A-Z ]+-----|\s/g, ""), "base64");
    const i = swapped.indexOf(Buffer.from(NAME)); swapped.write("bob", i);
    const sw = `-----BEGIN CERTIFICATE REQUEST-----\n${swapped.toString("base64")}\n-----END CERTIFICATE REQUEST-----\n`;
    expect(checkCsr(sw, "bob" + NAME.slice(3))).toEqual({ ok: false, why: "bad_signature" });
    for (const junk of ["", "not pem", "-----BEGIN CERTIFICATE REQUEST-----\nAAAA\n-----END CERTIFICATE REQUEST-----", good.slice(0, 200), good + good, "-----BEGIN CERTIFICATE REQUEST-----\n" + "A".repeat(20000) + "\n-----END CERTIFICATE REQUEST-----"]) {
      expect(checkCsr(junk, NAME).ok, junk.slice(0, 30)).toBe(false);
    }
  });
  it("returns the public key and its DER for the order", () => {
    const r = checkCsr(csr({}), NAME);
    expect(r.ok && r.publicKey.asymmetricKeyType).toBe("ec");
    expect(r.ok && r.spkiDer.length).toBeGreaterThan(60);
  });
});
