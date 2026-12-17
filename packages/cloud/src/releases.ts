// D139(b): the release mirror. The cloud serves the release files from ORCIE_CLOUD_RELEASES_DIR, read-only, for installs where
// GitHub is unreachable (China). Only names that match the layout below are served; there is no directory listing, no other
// file and no symlink out of the folder. A mirror is only a transport: install.sh accepts what it gets here only if the
// release's SHA256SUMS is signed by the release key pinned in install.sh. Author: automapal-backend-dev.
//
//   /releases/LATEST                                  the newest version, one line
//   /releases/<X.Y.Z>/orcie-<X.Y.Z>.tar.gz            the release, and its .sha256
//   /releases/<X.Y.Z>/SHA256SUMS, SHA256SUMS.sig      what the release published (the Orcie and Node tarballs), signed
//   /releases/node/v<A.B.C>/node-v<A.B.C>-<linux|darwin>-<x64|arm64>.tar.gz, SHASUMS256.txt   (nodejs.org's layout)
import { createReadStream, type Stats } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";

const V = "(?:0|[1-9][0-9]{0,3})\\.(?:0|[1-9][0-9]{0,3})\\.(?:0|[1-9][0-9]{0,3})";
const ORCIE = new RegExp(`^/releases/(${V})/(orcie-(${V})\\.tar\\.gz(?:\\.sha256)?|SHA256SUMS|SHA256SUMS\\.sig)$`);
const NODE = new RegExp(`^/releases/node/v(${V})/(node-v(${V})-(?:linux|darwin)-(?:x64|arm64)\\.tar\\.gz|SHASUMS256\\.txt)$`);

/** The folder parts of a release path, or undefined for anything not in the layout (a version inside a name must match its folder). */
export function releasePath(path: string): string[] | undefined {
  if (path === "/releases/LATEST") return ["LATEST"];
  const o = ORCIE.exec(path);
  if (o) return o[3] === undefined || o[3] === o[1] ? [o[1]!, o[2]!] : undefined;
  const n = NODE.exec(path);
  if (n) return n[3] === undefined || n[3] === n[1] ? ["node", `v${n[1]!}`, n[2]!] : undefined;
  return undefined;
}

const typeOf = (name: string): string => name.endsWith(".tar.gz") ? "application/gzip" : name.endsWith(".sig") ? "application/octet-stream" : "text/plain; charset=utf-8";

/** One `bytes=` range against a file of `size` bytes: [start, end] inclusive, "bad" (416), or undefined (send it all). */
export function parseRange(h: string | undefined, size: number): [number, number] | "bad" | undefined {
  if (h === undefined) return undefined;
  const m = /^bytes=([0-9]{0,15})-([0-9]{0,15})$/.exec(h.trim());
  if (!m) return undefined; // several ranges or another unit: the whole file, which RFC 9110 allows
  const [a, b] = [m[1]!, m[2]!];
  if (a === "" && b === "") return undefined;
  if (a === "") { const n = Number(b); return n === 0 || size === 0 ? "bad" : [Math.max(0, size - n), size - 1]; }
  const start = Number(a), end = b === "" ? size - 1 : Math.min(Number(b), size - 1);
  return start >= size || end < start ? "bad" : [start, end];
}

export function createReleases(o: { dir: string; onBytes?: (n: number) => void }) {
  let root: string | undefined;
  return {
    /** Handles /releases/*: true when it answered. */
    async handle(req: IncomingMessage, res: ServerResponse, path: string, m: string): Promise<boolean> {
      if (path !== "/releases" && !path.startsWith("/releases/")) return false;
      const common = { "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "content-security-policy": "default-src 'none'; frame-ancestors 'none'" };
      const notFound = () => { res.writeHead(404, { "content-type": "text/plain; charset=utf-8", "content-length": 10, ...common }); res.end(m === "HEAD" ? undefined : "not found\n"); };
      if (m !== "GET" && m !== "HEAD") { res.writeHead(405, { allow: "GET, HEAD", "content-length": 0, ...common }); res.end(); return true; }
      const parts = releasePath(path);
      if (!parts) { notFound(); return true; }
      root ??= await realpath(o.dir);
      const file = join(root, ...parts);
      let st: Stats;
      try {
        // A plain file only, and really where its name says (a symlinked version folder or file can't point elsewhere). The
        // name pattern keeps the parts to plain names, so with this the file is inside the folder.
        st = await lstat(file);
        if (!st.isFile() || (await realpath(file)) !== file) { notFound(); return true; }
      } catch { notFound(); return true; }
      const size = st.size, r = parseRange(req.headers.range, size);
      const cache = parts[0] === "LATEST" ? "public, max-age=60" : "public, max-age=86400, immutable";
      const head = { "content-type": typeOf(parts.at(-1)!), "accept-ranges": "bytes", "cache-control": cache, ...common };
      if (r === "bad") { res.writeHead(416, { ...head, "content-range": `bytes */${size}`, "content-length": 0 }); res.end(); return true; }
      const [start, end] = r ?? [0, size - 1];
      const length = size === 0 ? 0 : end - start + 1;
      res.writeHead(r ? 206 : 200, { ...head, "content-length": length, ...(r ? { "content-range": `bytes ${start}-${end}/${size}` } : {}) });
      if (m === "HEAD" || length === 0) { res.end(); return true; }
      o.onBytes?.(length);
      const s = createReadStream(file, { start, end });
      s.on("error", () => res.destroy());
      s.pipe(res);
      return true;
    },
  };
}
