// D63: the agent's side of fetch_file and share_file. The server pushes a fetched file here and pulls a shared one from here
// (host to container only). This side checks only paths: that a written file lands in the real files folder and that a shared
// file is a regular file inside the agent's storage. Limits, membership, taint and secrets are the server's.
import { closeSync, constants, readdirSync, rmSync, statfsSync, createReadStream, fstatSync, lstatSync, mkdirSync, openSync, readlinkSync, realpathSync, unlinkSync, writeSync, type ReadStream } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";

export const FILE_ID = /^f_[A-Za-z0-9_-]{22}$/;
export const FETCH_MAX_BYTES = 25 * 1024 * 1024;

/** A name safe on disk: its base name, only letters, digits, dot, dash, underscore and space, no leading dot, at most 100. */
export function diskName(name: string): string {
  const s = basename(String(name).replace(/\\/g, "/")).replace(/[^A-Za-z0-9._ -]/g, "_").replace(/^[.\s]+/, "").trim().slice(0, 100);
  return s || "file";
}

/** The files folder, created if missing; refused if it or any folder above it is a symbolic link (QA: a swapped files/). */
function realFolder(dir: string): string {
  const want = resolve(dir);
  mkdirSync(want, { recursive: true, mode: 0o700 });
  const st = lstatSync(want);
  if (!st.isDirectory() || realpathSync(want) !== want) throw new Error("the files folder is not a plain folder");
  return want;
}

/** Writes a fetched file as <dir>/<id>-<name>, mode 600, never through a link; returns its path. */
export function writeFetched(dir: string, id: string, name: string, bytes: Buffer): string {
  if (!FILE_ID.test(id)) throw new Error("bad file id");
  const folder = realFolder(dir);
  const p = join(folder, `${id}-${diskName(name)}`);
  try { const st = lstatSync(p); if (!st.isFile()) throw new Error("the file's place is taken by something that isn't a file"); unlinkSync(p); }
  catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  const fd = openSync(p, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    let off = 0;
    while (off < bytes.length) off += writeSync(fd, bytes, off, bytes.length - off);
  } finally { closeSync(fd); }
  // The folder could have been swapped between the check and the open: the file must be where it was meant to be.
  if (realpathSync(dirname(p)) !== folder) { try { unlinkSync(p); } catch { /* gone */ } throw new Error("the files folder changed while writing"); }
  return p;
}

/** Opens a file of the agent's storage to share: a regular file whose real path is inside `root`, at most `max` bytes. */
export function openShared(root: string, path: string, max: number): { name: string; size: number; stream: ReadStream } {
  const realRoot = realpathSync(resolve(root));
  const asked = isAbsolute(path) ? resolve(path) : resolve(realRoot, path);
  let real: string;
  try { real = realpathSync(asked); } catch { throw Object.assign(new Error("no such file"), { status: 404 }); }
  if (!real.startsWith(realRoot + sep)) throw Object.assign(new Error("only files in your own storage can be shared"), { status: 403 });
  // QA on D63: a folder on the way could be swapped for a link between the check and the open (O_NOFOLLOW covers only the last
  // part). The file opened must be the very one that was checked: same device and inode.
  const before = lstatSync(real);
  const fd = openSync(real, constants.O_RDONLY | constants.O_NOFOLLOW);
  const st = fstatSync(fd);
  // On Linux (the container) the kernel says what was really opened: it must still be the checked path.
  let opened = real;
  try { opened = readlinkSync(`/proc/self/fd/${fd}`); } catch { /* no /proc: the inode check below still applies */ }
  if (opened !== real || st.dev !== before.dev || st.ino !== before.ino) { closeSync(fd); throw Object.assign(new Error("the file changed while it was opened"), { status: 403 }); }
  if (!st.isFile()) { closeSync(fd); throw Object.assign(new Error("not a regular file"), { status: 403 }); }
  if (st.size > max) { closeSync(fd); throw Object.assign(new Error("the file is over 25 MB"), { status: 413 }); }
  return { name: basename(real), size: st.size, stream: createReadStream("", { fd, autoClose: true }) };
}

/** A download name the sidecar's list returned: plain characters, no slash, no leading dot, at most 100. */
export const DOWNLOAD_NAME = /^[A-Za-z0-9_-][A-Za-z0-9._ -]{0,99}$/;

export class DownloadRefused extends Error {
  constructor(readonly status: number, readonly code: "bad_name" | "too_large" | "quota" | "conflict", message: string) { super(message); }
}

/** Free bytes on the volume holding `dir` (its nearest existing parent). */
export function freeBytes(dir: string): number {
  let d = resolve(dir);
  for (;;) {
    try { const s = statfsSync(d); return Number(s.bavail) * Number(s.bsize); }
    catch (e) { const up = dirname(d); if (up === d) throw e; d = up; }
  }
}

/**
 * Writes a browser download as <dir>/<name>, mode 600, never through a link and never over an existing file. The cap and the
 * free space are checked here on every write, whatever the server checked. The bytes are never read or parsed.
 */
export function writeDownload(dir: string, name: string, bytes: Buffer, maxBytes: number, free: (dir: string) => number = freeBytes): string {
  if (!DOWNLOAD_NAME.test(name)) throw new DownloadRefused(400, "bad_name", "not a name the sidecar listed");
  if (bytes.length > maxBytes) throw new DownloadRefused(413, "too_large", `over the ${Math.floor(maxBytes / (1024 * 1024))} MB per-file cap`);
  const folder = realFolder(dir);
  if (bytes.length > free(folder)) throw new DownloadRefused(507, "quota", "would pass your storage quota");
  const p = join(folder, name);
  const fd = (() => {
    try { return openSync(p, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600); }
    catch (e) { if ((e as NodeJS.ErrnoException).code === "EEXIST" || (e as NodeJS.ErrnoException).code === "ELOOP") throw new DownloadRefused(409, "conflict", "a file with that name is already in downloads"); throw e; }
  })();
  try {
    let off = 0;
    while (off < bytes.length) off += writeSync(fd, bytes, off, bytes.length - off);
  } catch (e) { closeSync(fd); try { unlinkSync(p); } catch { /* gone */ } throw e; }
  closeSync(fd);
  if (realpathSync(dirname(p)) !== folder) { try { unlinkSync(p); } catch { /* gone */ } throw new Error("the downloads folder changed while writing"); }
  return p;
}

/** The owner's Clear: removes everything in the downloads folder (files, links without following them, folders); returns how many entries. */
export function clearDownloads(dir: string): number {
  const want = resolve(dir);
  let st;
  try { st = lstatSync(want); } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return 0; throw e; }
  if (st.isSymbolicLink()) { unlinkSync(want); return 1; }
  if (!st.isDirectory()) return 0;
  let n = 0;
  for (const name of readdirSync(want)) { rmSync(join(want, name), { recursive: true, force: true }); n++; }
  return n;
}
