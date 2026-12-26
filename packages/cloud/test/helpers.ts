// What the owner's Mac does (tools/cloud-root.mjs): make signing keys, seal their private halves to the cloud's wrapping key,
// and sign one list per day with the root key. Test-only; the real root key never exists in the repo.
import { createPublicKey, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";
import { KeyStore, CLOUD_ISSUER } from "../src/keystore.js";
import { ed25519FromSeed, newWrappingKey, seal, wrappingPublicFromRaw, type Sealed } from "../src/seal.js";

export const rawX = (k: KeyObject): string => k.export({ format: "jwk" }).x as string;
const b64 = (v: unknown): string => Buffer.from(JSON.stringify(v)).toString("base64url");

export function makeRoot() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const signList = (payload: Record<string, unknown>, typ = "orcie-keys+jwt"): string => {
    const head = `${b64({ alg: "EdDSA", typ })}.${b64({ iss: CLOUD_ISSUER, ...payload })}`;
    return `${head}.${sign(null, Buffer.from(head), privateKey).toString("base64url")}`;
  };
  return { publicKey, signList };
}

/**
 * A temp folder removed after the test file (lead #430): makeCloud and many tests open SQLite stores in it that stay open for
 * the file, at module or describe level as well as in tests, so it goes in one afterAll rather than per test. Under
 * ORCIE_TMP_GUARD=strict (tools/test-tmp-guard.mjs) a folder left behind fails the file. [automapal-orcie-be-4]
 */
const made: string[] = [];
afterAll(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 3 }); });
export function testDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}

export const TEST_NOW = 1_800_000_000;
export function makeCloud(root = makeRoot()) {
  const dir = testDir("orcie-cloud-");
  const wrap = newWrappingKey();
  const store = new KeyStore({ dbPath: join(dir, "cloud.db"), wrappingPrivatePem: wrap.privatePem, root: root.publicKey, nowMs: () => TEST_NOW * 1000 });
  const wrappingPub = wrappingPublicFromRaw(wrap.publicRaw)!;
  return { dir, wrap, store, root, wrappingPub };
}

export interface MacKey { kid: string; x: string; exp: number; sealed: Sealed }
export function macKey(wrappingPub: KeyObject, kid: string, exp: number): MacKey {
  const seed = randomBytes(32);
  return { kid, x: rawX(createPublicKey(ed25519FromSeed(seed))), exp, sealed: seal(seed, { kid, exp }, wrappingPub) };
}

export const writeSecret = (dir: string, name: string, body: string, mode = 0o600): string => { const p = join(dir, name); writeFileSync(p, body, { mode }); return p; };
export { createPublicKey };
