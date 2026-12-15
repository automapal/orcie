// Windows audit (docs/design/windows-audit.md, step 2): the one place that knows how the OS differs. Everything here takes the
// platform as an argument, so the units run the Windows branches on macOS and Linux with a fake runner.
//   B1: isPrivate / makePrivate (POSIX mode bits; on Windows the file's ACL, read by SID so a non-English Windows reads the same)
import { chmodSync, statSync, type Stats } from "node:fs";
import { execFileSync } from "node:child_process";

export interface Platform {
  readonly os: NodeJS.Platform;
  /** Runs a program with a fixed argument list (no shell) and returns stdout; throws on a non-zero exit. */
  readonly run: (cmd: string, args: readonly string[], env?: Record<string, string>) => string;
  readonly env: NodeJS.ProcessEnv;
}

export const hostPlatform: Platform = {
  os: process.platform,
  run: (cmd, args, env) => execFileSync(cmd, [...args], { encoding: "utf8", windowsHide: true, timeout: 15_000, maxBuffer: 1 << 20, ...(env ? { env: { ...process.env, ...env } } : {}) }),
  env: process.env,
};

export const isWin = (p: Platform = hostPlatform) => p.os === "win32";

// ---------------------------------------------------------------- B1: private files

/** Well-known SIDs that may hold a private file besides its owner: SYSTEM and the local Administrators group. */
const TRUSTED = new Set(["SY", "S-1-5-18", "BA", "S-1-5-32-544", "OW", "S-1-3-4"]);
/** Who may own a private file besides this user. */
const TRUSTED_OWNERS = new Set(["SY", "S-1-5-18", "BA", "S-1-5-32-544"]);

/** One allow ACE of an SDDL DACL: `(A;flags;rights;object;inherit-object;sid)`. */
interface Ace { readonly type: string; readonly rights: string; readonly sid: string }

export function parseDacl(sddl: string): { owner?: string; aces: Ace[] } | undefined {
  const owner = /O:([A-Z]{2}|S-1-[0-9-]+)/.exec(sddl)?.[1];
  const d = sddl.indexOf("D:");
  if (d < 0) return undefined;
  const dacl = sddl.slice(d + 2).replace(/S:.*$/, "");
  const aces: Ace[] = [];
  for (const m of dacl.matchAll(/\(([^)]*)\)/g)) {
    const f = m[1]!.split(";");
    if (f.length < 6) return undefined;
    aces.push({ type: f[0]!, rights: f[2]!, sid: f[5]! });
  }
  return { ...(owner ? { owner } : {}), aces };
}

/**
 * Windows: private when the file is owned by this user, SYSTEM or Administrators, and every allow ACE names the owner, this
 * user, SYSTEM or Administrators. Any other principal
 * (Everyone WD / S-1-1-0, Users BU / S-1-5-32-545, Authenticated Users AU / S-1-5-11, or anyone else) with any right means
 * not private. A DACL that can't be read, or a missing one (NO_ACCESS_CONTROL: everyone has full access), is not private.
 */
export function daclIsPrivate(sddl: string, userSid: string | undefined): boolean {
  const d = parseDacl(sddl);
  if (!d || /D:[A-Z]*NO_ACCESS_CONTROL/.test(sddl)) return false;
  // The owner can always change the ACL, so it must be this user, SYSTEM or Administrators (QA on f07a4cf7).
  const ownerOk = d.owner !== undefined && (TRUSTED_OWNERS.has(d.owner) || (userSid !== undefined && d.owner === userSid));
  if (!ownerOk) return false;
  for (const a of d.aces) {
    if (a.type !== "A" && a.type !== "OA") continue; // deny and audit entries take nothing away from privacy
    if (a.rights === "") continue;
    if (TRUSTED.has(a.sid) || a.sid === d.owner || (userSid !== undefined && a.sid === userSid)) continue;
    return false;
  }
  return true;
}

const sidCache = new WeakMap<Platform, string>();
/** This user's SID (`whoami /user /fo csv /nh` -> "machine\name","S-1-5-21-..."). */
export function userSid(p: Platform): string {
  const hit = sidCache.get(p); if (hit) return hit;
  const sid = /"(S-1-5-[0-9-]+)"\s*$/m.exec(p.run("whoami", ["/user", "/fo", "csv", "/nh"]))?.[1];
  if (!sid) throw new Error("could not read this Windows user's SID");
  sidCache.set(p, sid);
  return sid;
}

/** The file's security descriptor as SDDL. The path goes in an environment variable, never into the command text. */
function readSddl(path: string, p: Platform): string {
  return p.run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "(Get-Acl -LiteralPath $env:ORCIE_ACL_PATH).Sddl"], { ORCIE_ACL_PATH: path }).trim();
}

/** An ACL read is slow on Windows (PowerShell); cache it by path and the file's change and modification times and size, for at
 * most a minute (an ACL edit updates the change time on NTFS; the minute bounds anything that doesn't). */
const aclCache = new Map<string, { key: string; ok: boolean; at: number }>();
const ACL_TTL_MS = 60_000;

export function isPrivate(path: string, p: Platform = hostPlatform, st: Stats = statSync(path)): boolean {
  if (!isWin(p)) return (st.mode & 0o077) === 0;
  const key = `${st.ctimeMs}:${st.mtimeMs}:${st.size}`;
  const hit = aclCache.get(path);
  if (hit && hit.key === key && Date.now() - hit.at < ACL_TTL_MS) return hit.ok;
  let ok = false;
  try { ok = daclIsPrivate(readSddl(path, p), userSid(p)); } catch { ok = false; }
  aclCache.set(path, { key, ok, at: Date.now() });
  return ok;
}

/** POSIX: chmod 600 (700 for a folder). Windows: no inherited entries, full control for this user only. */
export function makePrivate(path: string, p: Platform = hostPlatform, o: { dir?: boolean } = {}): void {
  if (!isWin(p)) { chmodSync(path, o.dir ? 0o700 : 0o600); return; }
  const grant = o.dir ? `*${userSid(p)}:(OI)(CI)F` : `*${userSid(p)}:F`;
  p.run("icacls", [path, "/inheritance:r", "/grant:r", grant, "/Q"]);
  p.run("icacls", [path, "/remove:g", "*S-1-1-0", "*S-1-5-32-545", "*S-1-5-11", "/Q"]);
  aclCache.delete(path);
}

// ---------------------------------------------------------------- B2: host folders for Docker mounts

/** POSIX form: absolute, and no ":" or "," (either would change a --mount option). */
const POSIX_HOST_PATH = /^\/[^:,\0\r\n]*$/;
/** Windows form (Docker Desktop): a drive letter, then no further ":" and no ","; \ or / separators. */
const WIN_HOST_PATH = /^[A-Za-z]:[\\/][^:,\0\r\n]*$/;

/**
 * A host folder or file Orcie hands to `docker --mount ...,src=<path>` or `--security-opt seccomp=<path>`: absolute, no
 * mount-option characters, no control characters, and no ".." segment (split on both separators on Windows). The Windows form
 * is accepted only on Windows.
 */
export function hostPathOk(path: string, p: Platform = hostPlatform): boolean {
  if (POSIX_HOST_PATH.test(path)) return !path.split("/").includes("..");
  if (isWin(p) && WIN_HOST_PATH.test(path)) return !path.split(/[\\/]/).includes("..");
  return false;
}
