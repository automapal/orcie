// Windows audit (docs/design/windows-audit.md, step 2): the one place that knows how the OS differs. Everything here takes the
// platform as an argument, so the units run the Windows branches on macOS and Linux with a fake runner.
//   B1: isPrivate / makePrivate (POSIX mode bits; on Windows the file's ACL, read by SID so a non-English Windows reads the same)
import { chmodSync, statSync, type Stats } from "node:fs";
import { execFileSync } from "node:child_process";
import { posix, win32 } from "node:path";
// N5: the atomic write's rename, retried on Windows while the target is held open (one implementation, in relay).
export { renameWithRetry } from "@orcie/relay";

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

/** Where findOnPath looks, and how it tests a candidate (an executable file on POSIX; any file on Windows). */
export interface PathLookup {
  readonly os: NodeJS.Platform | string;
  readonly path: string;
  /** Windows: the PATHEXT list; default .COM;.EXE;.BAT;.CMD. */
  readonly pathext?: string | undefined;
  readonly exists: (p: string) => boolean;
}

/**
 * A command by name on the PATH, then in any extra folders (audit N1). Relative PATH entries (".", "bin") are skipped, so a
 * program in whatever folder we run from is never picked. Windows: PATH is ;-separated, absolute means a drive or UNC path,
 * and a bare name is tried with each PATHEXT ending.
 */
export function findOnPath(name: string, l: PathLookup, extra: readonly string[] = []): string | undefined {
  if (l.os === "win32") {
    const exts = (l.pathext ?? ".COM;.EXE;.BAT;.CMD").split(";").filter((e) => /^\.[A-Za-z0-9]+$/.test(e));
    const names = win32.extname(name) ? [name] : exts.map((e) => name + e.toLowerCase());
    const dirs = [...l.path.split(";").filter((d) => d !== "" && win32.isAbsolute(d) && /^([A-Za-z]:\\|\\\\)/.test(d)), ...extra];
    for (const d of dirs) for (const n of names) { const p = win32.join(d, n); if (l.exists(p)) return p; }
    return undefined;
  }
  const dirs = [...l.path.split(posix.delimiter).filter((d) => d !== "" && posix.isAbsolute(d)), ...extra];
  for (const d of dirs) { const p = posix.join(d, name); if (l.exists(p)) return p; }
  return undefined;
}

/** An argument cmd.exe passes through unchanged: no quotes, spaces, %, !, ^, &, |, <, > or line breaks. */
const CMD_SAFE_ARG = /^[A-Za-z0-9@._\/:=+,-]+$/;

/**
 * How to start a command (audit N2). A Windows .cmd or .bat (npm.cmd, the Claude CLI's shim) runs only through cmd.exe since
 * Node's CVE-2024-27980 fix, and cmd.exe re-reads the line, so it is allowed only with fixed, plain arguments: anything cmd.exe
 * could read as syntax is refused (undefined), never escaped. Everything else runs directly, without a shell.
 */
export function spawnPlan(cmd: string, args: readonly string[], os: NodeJS.Platform | string, resolve: (name: string) => string | undefined):
  { cmd: string; args: readonly string[]; shell: boolean } | undefined {
  if (os !== "win32") return { cmd, args, shell: false };
  const full = win32.isAbsolute(cmd) ? cmd : resolve(cmd) ?? cmd;
  if (!/\.(cmd|bat)$/i.test(full)) return { cmd: full, args, shell: false };
  if (/["%!^&|<>\r\n]/.test(full) || !args.every((a) => CMD_SAFE_ARG.test(a))) return undefined;
  return { cmd: `"${full}"`, args, shell: true };
}

/** Windows: what a child process needs besides PATH (without SystemRoot Node can't load sockets or crypto in the child). */
const WIN_CHILD_ENV = ["SystemRoot", "SystemDrive", "windir", "ComSpec", "PATHEXT", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP",
  "ProgramFiles", "ProgramFiles(x86)", "ProgramData"] as const;

/**
 * The OS part of a child's environment, from an allowlist (audit N3): PATH as is and HOME; on Windows also the variables above.
 * Nothing else from the shell is passed on. `src` is read by name, so Windows' case-insensitive process.env gives "Path" as PATH.
 */
export function childEnv(src: NodeJS.ProcessEnv, os: NodeJS.Platform | string = hostPlatform.os): Record<string, string> {
  const keys = ["PATH", "HOME", ...(os === "win32" ? WIN_CHILD_ENV : [])];
  const out: Record<string, string> = {};
  for (const k of keys) { const v = src[k] ?? (os === "win32" ? lookupCaseless(src, k) : undefined); if (v !== undefined && v !== "") out[k] = v; }
  if (out["PATH"] === undefined) out["PATH"] = "";
  return out;
}
const lookupCaseless = (src: NodeJS.ProcessEnv, k: string) => { const u = k.toUpperCase(); for (const [n, v] of Object.entries(src)) if (n.toUpperCase() === u) return v; return undefined; };

/**
 * How to run the launcher (`orcie restart` after an update). On Windows it is bin/orcie.cjs, which Windows can't start by
 * itself, so it runs under this Node; on macOS and Linux the launcher (a script with a #! line) runs directly.
 */
export function launcherSpawn(launcher: string, args: readonly string[], os: NodeJS.Platform | string = hostPlatform.os, execPath = process.execPath):
  { cmd: string; args: string[] } {
  return os === "win32" ? { cmd: execPath, args: ["--no-warnings", launcher, ...args] } : { cmd: launcher, args: [...args] };
}

/**
 * How to open a link in the user's browser (audit N7), or undefined when it can't be opened safely. Only http and https,
 * normalised by URL (so spaces and quotes are percent-encoded). No shell anywhere: macOS `open`, Linux `xdg-open`, Windows
 * `rundll32 url.dll,FileProtocolHandler` (`start` would go through cmd.exe, which reads &, ^ and % in the link).
 */
export function openUrlCommand(url: string, os: NodeJS.Platform | string = hostPlatform.os, env: NodeJS.ProcessEnv = hostPlatform.env): { cmd: string; args: string[] } | undefined {
  let href: string;
  try { const u = new URL(url); if (u.protocol !== "http:" && u.protocol !== "https:") return undefined; href = u.href; } catch { return undefined; }
  if (/[\s"\u0000-\u001f\u007f]/.test(href)) return undefined;
  if (os === "darwin") return { cmd: "open", args: [href] };
  if (os === "win32") {
    // rundll32 from System32 itself, never a rundll32 found first on the PATH (QA on 1b9d2015).
    const root = env["SystemRoot"] ?? env["SYSTEMROOT"];
    if (!root || !/^[A-Za-z]:\\/.test(root)) return undefined;
    return { cmd: win32.join(root, "System32", "rundll32.exe"), args: ["url.dll,FileProtocolHandler", href] };
  }
  return { cmd: "xdg-open", args: [href] };
}

/**
 * One spelling of a host path as Docker may report it in a container's mounts (audit N8), for comparing two paths. On macOS
 * and Linux: the path without a trailing slash. On Windows Docker gives `C:\Orcie\x`, `C:/Orcie/x`, `/c/Orcie/x`,
 * `/mnt/host/c/Orcie/x`, `/run/desktop/mnt/host/c/Orcie/x` or `/host_mnt/c/Orcie/x` depending on the CLI and version; all
 * become `c:/orcie/x` (lower case: Windows paths are case-insensitive, audit N9).
 */
export function dockerMountKey(p: string, os: NodeJS.Platform | string = hostPlatform.os): string {
  if (os !== "win32") return p.replace(/\/+$/, "") || "/";
  let s = p.replace(/\\/g, "/");
  const m = /^(?:\/run\/desktop\/mnt\/host|\/mnt\/host|\/host_mnt)?\/([A-Za-z])(\/.*)?$/.exec(s);
  if (m) s = `${m[1]}:${m[2] ?? "/"}`;
  s = s.replace(/^([A-Za-z]):(?!\/)/, "$1:/");
  return s.toLowerCase().replace(/\/+$/, "").replace(/^([a-z]:)$/, "$1/");
}

/**
 * The tar to run on the host (audit N10). macOS and Linux: `tar` from the PATH, as before. Windows: always the bsdtar that
 * ships in %SystemRoot%\System32 (Windows 10 1803 and later), by full path. Git for Windows puts GNU tar first on many PATHs,
 * and GNU tar reads an archive path like `C:\...` as `host:file`, a remote archive. bsdtar takes the same flags we use
 * (-czf, -tzf, -C, --exclude). Undefined when SystemRoot isn't a drive path.
 */
export function tarCommand(os: NodeJS.Platform | string = hostPlatform.os, env: NodeJS.ProcessEnv = hostPlatform.env): string | undefined {
  if (os !== "win32") return "tar";
  const root = env["SystemRoot"] ?? env["SYSTEMROOT"];
  return root && /^[A-Za-z]:\\/.test(root) ? win32.join(root, "System32", "tar.exe") : undefined;
}
