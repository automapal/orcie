// D97(a) slice 3: the certificate request the instance sends to the cloud. Node can't make one, so the small PKCS#10 structure is built here:
// subject CN = the name, exactly one subjectAltName dNSName = the name, signed with the instance's own P-256 key (ecdsa-with-SHA256).
// The cloud checks the same things (packages/cloud/src/csr.ts). Author: automapal-backend-dev-2.
import { createPublicKey, sign, type KeyObject } from "node:crypto";

const len = (n: number): Buffer => (n < 128 ? Buffer.from([n]) : n < 256 ? Buffer.from([0x81, n]) : Buffer.from([0x82, n >> 8, n & 255]));
const der = (tag: number, ...parts: Buffer[]): Buffer => { const body = Buffer.concat(parts); return Buffer.concat([Buffer.from([tag]), len(body.length), body]); };
const oid = (bytes: number[]): Buffer => der(0x06, Buffer.from(bytes));
const OID_CN = [0x55, 0x04, 0x03];
const OID_EXT_REQ = [0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x09, 0x0e];
const OID_SAN = [0x55, 0x1d, 0x11];
const OID_ECDSA_SHA256 = [0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02];

export function buildCsr(key: KeyObject, name: string): string {
  const host = Buffer.from(name, "ascii");
  if (host.length === 0 || host.length > 200 || !/^[a-z0-9.-]+$/.test(name)) throw new Error("bad name");
  const spki = createPublicKey(key).export({ type: "spki", format: "der" });
  const subject = der(0x30, der(0x31, der(0x30, oid(OID_CN), der(0x0c, host))));
  const san = der(0x30, der(0x30, oid(OID_SAN), der(0x04, der(0x30, der(0x82, host)))));
  const attrs = der(0xa0, der(0x30, oid(OID_EXT_REQ), der(0x31, san)));
  const info = der(0x30, der(0x02, Buffer.from([0])), subject, spki, attrs);
  const sig = sign("sha256", info, key); // DER ECDSA-Sig-Value
  const csr = der(0x30, info, der(0x30, oid(OID_ECDSA_SHA256)), der(0x03, Buffer.from([0]), sig));
  const b64 = csr.toString("base64").replace(/(.{64})/g, "$1\n").trimEnd();
  return `-----BEGIN CERTIFICATE REQUEST-----\n${b64}\n-----END CERTIFICATE REQUEST-----\n`;
}
