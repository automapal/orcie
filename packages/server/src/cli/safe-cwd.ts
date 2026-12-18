// Setup run from a folder that was deleted (or that the service user can't reach): every child `sh` would print `getcwd() failed`.
// Setup leaves it before it spawns anything: `/` for a server install, the home folder otherwise (`/` when that fails too). Every path
// setup uses is absolute (the install root, the data folder), so nothing depends on the folder it was started in.
// [automapal-orcie-be-4]

/** Moves this process to `/` (server install) or `home`, falling back to `/`. Returns the folder it moved to, or undefined. */
export function leaveStartFolder(serverMode: boolean, home: string | undefined, chdir: (dir: string) => void = process.chdir): string | undefined {
  for (const dir of serverMode || !home ? ["/"] : [home, "/"]) {
    try { chdir(dir); return dir; } catch { /* try the next */ }
  }
  return undefined;
}
