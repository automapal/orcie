// Configuration: paths and keys come only from the environment or a file, never from the repo. Secret files must be mode 600
// (nothing for group or other), and may not sit inside a git repository.
import { NAME_DOMAIN } from "@orcie/contract";
import { createPublicKey, type KeyObject } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";

export class ConfigError extends Error {
  constructor(readonly code: string, detail = "") { super(detail ? `${code}: ${detail}` : code); }
}

const insideGitRepo = (path: string, isDir = false): boolean => {
  let d = isDir ? resolve(path) : dirname(resolve(path));
  for (;;) {
    if (existsSync(resolve(d, ".git"))) return true;
    const up = dirname(d);
    if (up === d) return false;
    d = up;
  }
};

/** Throws unless the file exists, is a regular file with no access for group or other, and is outside any git repository. */
export function checkSecretFile(path: string): void {
  let st;
  try { st = statSync(path); } catch { throw new ConfigError("secret_missing", path); }
  if (!st.isFile()) throw new ConfigError("secret_not_a_file", path);
  if ((st.mode & 0o077) !== 0) throw new ConfigError("secret_mode", `${path} must be mode 600`);
  if (insideGitRepo(path)) throw new ConfigError("secret_in_repo", path);
}

/** The data directory: exists, owned access only (mode 700), outside any git repository. */
export function checkDataDir(path: string): void {
  let st;
  try { st = statSync(path); } catch { throw new ConfigError("data_dir_missing", path); }
  if (!st.isDirectory()) throw new ConfigError("data_dir_missing", path);
  if ((st.mode & 0o077) !== 0) throw new ConfigError("data_dir_mode", `${path} must be mode 700`);
  if (insideGitRepo(path, true)) throw new ConfigError("data_dir_in_repo", path);
}

export const ed25519Public = (x: string): KeyObject => {
  if (!/^[A-Za-z0-9_-]{43}$/.test(x)) throw new ConfigError("root_public_invalid");
  try { return createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x }, format: "jwk" }); } catch { throw new ConfigError("root_public_invalid"); }
};

export interface CloudConfig {
  readonly dataDir: string;
  readonly wrappingKeyPath: string;
  readonly root: KeyObject;
  readonly host: string;
  readonly port: number;
  /** The real Google client. Without it the real entry point refuses to start. */
  readonly googleClientId: string;
  readonly googleClientSecretPath: string;
  /** The relay's public key for name lookups, pinned here and never fetched. Absent: the lookup route stays closed. */
  readonly relayPublic?: KeyObject;
  /** The cloud's public origin (links it hands out, Google's redirect address). Default https://orcie.automapal.com. */
  readonly publicOrigin: string;
  /** The domain instance names live under. Default NAME_DOMAIN (user.orcie.automapal.com). */
  readonly nameDomain: string;
  /** D74: the folder the official website is served from (the repo's `site/`, copied to the VM). Absent: no site. */
  readonly siteDir?: string;
}

export function loadConfig(env: NodeJS.ProcessEnv): CloudConfig {
  const need = (k: string): string => { const v = env[k]; if (!v) throw new ConfigError("config_missing", k); return v; };
  const dataDir = resolve(need("ORCIE_CLOUD_DATA_DIR"));
  checkDataDir(dataDir);
  const wrappingKeyPath = resolve(need("ORCIE_CLOUD_WRAPPING_KEY"));
  checkSecretFile(wrappingKeyPath);
  const rootX = env["ORCIE_CLOUD_ROOT_PUBLIC"] ?? (env["ORCIE_CLOUD_ROOT_PUBLIC_FILE"] ? readFileSync(env["ORCIE_CLOUD_ROOT_PUBLIC_FILE"], "utf8").trim() : undefined);
  if (!rootX) throw new ConfigError("config_missing", "ORCIE_CLOUD_ROOT_PUBLIC");
  // The real Google client is required; there is no environment switch for a fake one (tests pass it in code).
  const googleClientId = env["ORCIE_CLOUD_GOOGLE_CLIENT_ID"];
  const googleClientSecretPath = env["ORCIE_CLOUD_GOOGLE_CLIENT_SECRET_FILE"];
  if (!googleClientId || !googleClientSecretPath) throw new ConfigError("google_not_configured");
  checkSecretFile(resolve(googleClientSecretPath));
  const port = Number(env["ORCIE_CLOUD_PORT"] ?? 8443);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ConfigError("config_invalid", "ORCIE_CLOUD_PORT");
  const relayX = env["ORCIE_CLOUD_RELAY_PUBLIC"] ?? (env["ORCIE_CLOUD_RELAY_PUBLIC_FILE"] ? readFileSync(env["ORCIE_CLOUD_RELAY_PUBLIC_FILE"], "utf8").trim() : undefined);
  const publicOrigin = env["ORCIE_CLOUD_PUBLIC_ORIGIN"] ?? "https://orcie.automapal.com";
  let po: URL;
  try { po = new URL(publicOrigin); } catch { throw new ConfigError("config_invalid", "ORCIE_CLOUD_PUBLIC_ORIGIN"); }
  if (po.protocol !== "https:" || po.origin !== publicOrigin) throw new ConfigError("config_invalid", "ORCIE_CLOUD_PUBLIC_ORIGIN");
  const nameDomain = env["ORCIE_CLOUD_NAME_DOMAIN"] ?? NAME_DOMAIN;
  if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(nameDomain)) throw new ConfigError("config_invalid", "ORCIE_CLOUD_NAME_DOMAIN");
  const siteDir = env["ORCIE_CLOUD_SITE_DIR"] ? resolve(env["ORCIE_CLOUD_SITE_DIR"]) : undefined;
  if (siteDir) { let ok = false; try { ok = statSync(siteDir).isDirectory(); } catch { /* missing */ } if (!ok) throw new ConfigError("config_invalid", "ORCIE_CLOUD_SITE_DIR"); }
  return { ...(siteDir ? { siteDir } : {}), publicOrigin, nameDomain, ...(relayX ? { relayPublic: ed25519Public(relayX) } : {}), dataDir, wrappingKeyPath, root: ed25519Public(rootX), host: env["ORCIE_CLOUD_HOST"] ?? "127.0.0.1", port, googleClientId, googleClientSecretPath: resolve(googleClientSecretPath) };
}
