// This instance's peer identity (C2, D44): an Ed25519 key kept in the data folder (mode 600) and a self-signed certificate for
// it, made here because Node has no certificate builder. Only DER encoding is written here; signing is Node's own.
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface PeerIdentity {
  readonly instanceId: string;
  /** Raw 32-byte Ed25519 public key. */
  readonly publicKey: Buffer;
  readonly keyPem: string;
  readonly certPem: string;
}

const len = (n: number) => (n < 128 ? Buffer.from([n]) : n < 256 ? Buffer.from([0x81, n]) : Buffer.from([0x82, n >> 8, n & 255]));
const tlv = (tag: number, ...parts: Buffer[]) => { const b = Buffer.concat(parts); return Buffer.concat([Buffer.from([tag]), len(b.length), b]); };
const seq = (...p: Buffer[]) => tlv(0x30, ...p);
const oid = (bytes: number[]) => tlv(0x06, Buffer.from(bytes));
const ED25519 = seq(oid([0x2b, 101, 112]));
const name = (cn: string) => seq(tlv(0x31, seq(oid([0x55, 4, 3]), tlv(0x0c, Buffer.from(cn, "utf8")))));
const gtime = (d: Date) => tlv(0x18, Buffer.from(`${d.toISOString().replace(/[-:T]/g, "").slice(0, 14)}Z`));

/** A self-signed X.509 v3 certificate for an Ed25519 key. Peers pin the key, never the name or dates. */
export function selfSignedCert(priv: KeyObject, pub: KeyObject): string {
  const tbs = seq(
    tlv(0xa0, tlv(0x02, Buffer.from([2]))), tlv(0x02, Buffer.from([1])), ED25519, name("orcie"),
    seq(gtime(new Date("2026-01-01T00:00:00Z")), gtime(new Date("2126-01-01T00:00:00Z"))), name("orcie"),
    pub.export({ type: "spki", format: "der" }),
  );
  const der = seq(tbs, ED25519, tlv(0x03, Buffer.from([0]), sign(null, tbs, priv)));
  return `-----BEGIN CERTIFICATE-----\n${der.toString("base64").match(/.{1,64}/g)!.join("\n")}\n-----END CERTIFICATE-----\n`;
}

export const rawEd25519 = (k: KeyObject): Buffer => k.export({ type: "spki", format: "der" }).subarray(12);
export const instanceIdOf = (raw: Uint8Array): string => createHash("sha256").update(raw).digest().subarray(0, 16).toString("hex");

export function loadPeerIdentity(dataDir: string): PeerIdentity {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const file = join(dataDir, "peer-key.pem");
  if (!existsSync(file)) {
    const { privateKey } = generateKeyPairSync("ed25519");
    writeFileSync(file, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  }
  chmodSync(file, 0o600);
  const keyPem = readFileSync(file, "utf8");
  const priv = createPrivateKey(keyPem), pub = createPublicKey(priv);
  const raw = rawEd25519(pub);
  return { instanceId: instanceIdOf(raw), publicKey: raw, keyPem, certPem: selfSignedCert(priv, pub) };
}
