// D97(a): the instance's own TLS key. An ECDSA P-256 key made here, kept beside server.key (outside the data and repository folders, so
// a backup of either never carries it) with mode 600, and never sent anywhere:
// the cloud sees only a CSR (its public half) when a certificate is ordered. Made once; the same file after a restart.
// Author: automapal-backend-dev-2.
import { createPrivateKey, generateKeyPairSync, type KeyObject } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isPrivate, makePrivate } from "./platform.js";
import { dirname, join } from "node:path";
import { defaultKeyPath, inside } from "./server-key.js";

export const TLS_KEY_FILE = "instance-tls.key";

/** Where the key lives: the folder of server.key (D117 keeps that outside the data folder). */
export const defaultTlsKeyPath = (env: NodeJS.ProcessEnv = process.env): string => join(dirname(defaultKeyPath(env)), TLS_KEY_FILE);

/** The key in `instance-tls.key` beside the server key, made if there is none. Refused when the path is inside the data or repository folder. A file that isn't a P-256 key, or that others can read, is refused
 *  (or tightened to 600 when it is only the mode that is off) instead of being replaced: an overwritten key would orphan the certificate. */
export function ensureInstanceTlsKey(opts: { dataDir: string; repoDir?: string; path?: string }): { key: KeyObject; pem: string; created: boolean } {
  const path = opts.path ?? defaultTlsKeyPath();
  for (const [dir, what] of [[opts.dataDir, "data"], [opts.repoDir, "repository"]] as const) {
    if (dir && inside(path, dir)) throw new Error(`refusing: the instance TLS key file must be outside the ${what} folder`);
  }
  if (existsSync(path)) {
    if (!isPrivate(path)) makePrivate(path); // Windows audit B1: an ACL there, mode 600 elsewhere
    const pem = readFileSync(path, "utf8");
    let key: KeyObject;
    try { key = createPrivateKey(pem); } catch { throw new Error(`${TLS_KEY_FILE} is not a private key`); }
    const d = key.asymmetricKeyDetails;
    if (key.asymmetricKeyType !== "ec" || d?.namedCurve !== "prime256v1") throw new Error(`${TLS_KEY_FILE} is not an ECDSA P-256 key`);
    return { key, pem, created: false };
  }
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }) as string;
  writeFileSync(path, pem, { mode: 0o600, flag: "wx" }); // wx: never over another process's key
  makePrivate(path);
  return { key: privateKey, pem, created: true };
}
