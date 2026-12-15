// The server key (spec 04 section 2): 32 random bytes in a file outside the data and repository folders, owner-only, or given
// by ORCIE_SERVER_KEY (base64). It encrypts the TOTP secret and keys the recovery-code hashes. It never appears in logs.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isPrivate, makePrivate } from "./platform.js";
import { homedir, platform } from "node:os";
import { dirname, join, relative, resolve, isAbsolute, win32 } from "node:path";
import { createHash, createHmac, randomBytes } from "node:crypto";

/**
 * Where the key file lives: $XDG_CONFIG_HOME when set, else the platform's config folder, in automapal-orcie/. Windows (audit
 * N4, D121): %LOCALAPPDATA%\Orcie\config\server.key, local so keys never roam to another machine, outside the data folder.
 */
export function defaultKeyPath(env: NodeJS.ProcessEnv = process.env, os: NodeJS.Platform = platform()): string {
  const local = env["LOCALAPPDATA"];
  if (os === "win32" && !env["XDG_CONFIG_HOME"] && local && win32.isAbsolute(local)) return win32.join(local, "Orcie", "config", "server.key");
  const xdg = env["XDG_CONFIG_HOME"];
  const base = xdg && isAbsolute(xdg) ? xdg
    : os === "darwin" ? join(homedir(), "Library", "Application Support")
    : join(homedir(), ".config");
  return join(base, "automapal-orcie", "server.key");
}

export const inside = (child: string, parent: string) => { const r = relative(resolve(parent), resolve(child)); return r === "" || (!r.startsWith("..") && !isAbsolute(r)); };

export interface ServerKey {
  /** The key bytes, or undefined when it cannot be had without making a new one and `create` is false. */
  load(create: boolean): Buffer | undefined;
}

/** Refuses a key path inside the data folder or the repository: a backup of either must not carry the key. */
export function openServerKey(opts: { path?: string; envKey?: string; dataDir: string; repoDir?: string }): ServerKey {
  const path = opts.path ?? defaultKeyPath();
  for (const [dir, what] of [[opts.dataDir, "data"], [opts.repoDir, "repository"]] as const) {
    if (dir && inside(path, dir)) throw new Error(`refusing to start: the server key file must be outside the ${what} folder`);
  }
  let cached: Buffer | undefined;
  return {
    load(create) {
      if (cached) return cached;
      if (opts.envKey) {
        const k = Buffer.from(opts.envKey, "base64");
        if (k.length !== 32) throw new Error("ORCIE_SERVER_KEY must be 32 bytes, base64");
        return (cached = k);
      }
      if (existsSync(path)) {
        if (!isPrivate(path)) makePrivate(path); // Windows audit B1: an ACL there, mode 600 elsewhere
        const k = Buffer.from(readFileSync(path, "utf8").trim(), "base64");
        if (k.length !== 32) return undefined;
        return (cached = k);
      }
      if (!create) return undefined;
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      makePrivate(dirname(path), undefined, { dir: true });
      const k = randomBytes(32);
      writeFileSync(path, k.toString("base64") + "\n", { mode: 0o600, flag: "wx" });
      makePrivate(path);
      return (cached = k);
    },
  };
}

/** A key for one purpose, derived from the server key, so one use can never stand in for another. */
export const derive = (key: Buffer, purpose: string) => createHmac("sha256", key).update(`orcie/${purpose}`).digest();
/** Stored next to what the key protects, to tell a missing or replaced key from a wrong code. */
export const keyFingerprint = (key: Buffer) => createHash("sha256").update(derive(key, "fingerprint")).digest("hex").slice(0, 32);
