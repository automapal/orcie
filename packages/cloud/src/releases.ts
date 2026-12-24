// D139(b): the release mirror. The cloud serves the release files from ORCIE_CLOUD_RELEASES_DIR, read-only, for installs where
// GitHub is unreachable (China). Only names that match the layout below are served; there is no directory listing, no other
// file and no symlink out of the folder. A mirror is only a transport: install.sh accepts what it gets here only if the
// release's SHA256SUMS is signed by the release key pinned in install.sh. Author: automapal-backend-dev.
//
//   /releases/LATEST                                  the newest version, one line
//   /releases/install.sh                              the newest release's installer (stamped with its version)
//   /releases/<X.Y.Z>/orcie-<X.Y.Z>.tar.gz            the release, and its .sha256
//   /releases/<X.Y.Z>/orcie-<X.Y.Z>-<linux|darwin>-<x64|arm64>   a single binary (#643), and its .sha256 [automapal-orcie-be-4]
//   /releases/<X.Y.Z>/SHA256SUMS, SHA256SUMS.sig      what the release published (the Orcie and Node tarballs, the binaries), signed
//   /releases/node/v<A.B.C>/node-v<A.B.C>-<linux|darwin>-<x64|arm64>.tar.gz, SHASUMS256.txt   (nodejs.org's layout)
import { createReadStream, type Stats } from "node:fs";
import { lstat, realpath } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";

const V = "(?:0|[1-9][0-9]{0,3})\\.(?:0|[1-9][0-9]{0,3})\\.(?:0|[1-9][0-9]{0,3})";
const ORCIE = new RegExp(`^/releases/(${V})/(orcie-(${V})(?:\\.tar\\.gz|-(?:linux|darwin)-(?:x64|arm64))(?:\\.sha256)?|SHA256SUMS|SHA256SUMS\\.sig)$`);
const NODE = new RegExp(`^/releases/node/v(${V})/(node-v(${V})-(?:linux|darwin)-(?:x64|arm64)\\.tar\\.gz|SHASUMS256\\.txt)$`);

/** The folder parts of a release path, or undefined for anything not in the layout (a version inside a name must match its folder). */
export function releasePath(path: string): string[] | undefined {
  if (path === "/releases/LATEST") return ["LATEST"];
  if (path === "/releases/install.sh") return ["install.sh"]; // the newest release's installer, for where GitHub can't be reached
  const o = ORCIE.exec(path);
  if (o) return o[3] === undefined || o[3] === o[1] ? [o[1]!, o[2]!] : undefined;
  const n = NODE.exec(path);
  if (n) return n[3] === undefined || n[3] === n[1] ? ["node", `v${n[1]!}`, n[2]!] : undefined;
  return undefined;
}

const BINARY = /^orcie-[0-9.]+-(?:linux|darwin)-(?:x64|arm64)$/; // #643: a single binary is bytes, not text
const typeOf = (name: string): string => name.endsWith(".sh") ? "text/x-shellscript; charset=utf-8" : name.endsWith(".tar.gz") ? "application/gzip" : name.endsWith(".sig") || BINARY.test(name) ? "application/octet-stream" : "text/plain; charset=utf-8";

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

/**
 * QA-2 on 23204e73: downloads have their own budget, so one address can't run up the egress the owner pays for, or crowd out
 * sign-in on the same VM. Per client address and for the whole mirror, per hour; past either, 429 with Retry-After.
 * Defaults: 500 MB per address (about ten installs with Node), 20 GB in all.
 */
export const RELEASE_BYTES_PER_ADDR_HOUR = 500 * 1024 * 1024, RELEASE_BYTES_ALL_HOUR = 20 * 1024 * 1024 * 1024;
const HOUR_MS = 3_600_000;

export function createReleases(o: { dir: string; onBytes?: (n: number) => void; nowMs?: () => number; perAddr?: number; total?: number; maxAddrs?: number }) {
  let root: string | undefined;
  const nowMs = o.nowMs ?? Date.now;
  const perAddr = o.perAddr ?? RELEASE_BYTES_PER_ADDR_HOUR, total = o.total ?? RELEASE_BYTES_ALL_HOUR, maxAddrs = o.maxAddrs ?? 50_000;
  const used = new Map<string, { until: number; n: number }>();
  let all = { until: 0, n: 0 };
  /** Spends `n` bytes for `addr` in this hour: undefined when allowed, else the seconds until the budget that ran out resets. */
  const spend = (addr: string, n: number): number | undefined => {
    const now = nowMs();
    if (all.until <= now) all = { until: now + HOUR_MS, n: 0 };
    let u = used.get(addr);
    if (!u || u.until <= now) {
      if (used.size >= maxAddrs) for (const [k, v] of used) if (v.until <= now || used.size >= maxAddrs) used.delete(k); else break;
      u = { until: now + HOUR_MS, n: 0 };
      used.set(addr, u);
    }
    if (u.n + n > perAddr) return Math.ceil((u.until - now) / 1000);
    if (all.n + n > total) return Math.ceil((all.until - now) / 1000);
    u.n += n; all.n += n;
    return undefined;
  };
  return {
    /** Handles /releases/*: true when it answered. `addr` is the client address the budget counts against. */
    async handle(req: IncomingMessage, res: ServerResponse, path: string, m: string, addr = "unknown"): Promise<boolean> {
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
      const cache = parts[0] === "LATEST" || parts[0] === "install.sh" ? "public, max-age=60" : "public, max-age=86400, immutable";
      const head = { "content-type": typeOf(parts.at(-1)!), "accept-ranges": "bytes", "cache-control": cache, ...common };
      if (r === "bad") { res.writeHead(416, { ...head, "content-range": `bytes */${size}`, "content-length": 0 }); res.end(); return true; }
      const [start, end] = r ?? [0, size - 1];
      const length = size === 0 ? 0 : end - start + 1;
      if (m === "HEAD" || length === 0) { res.writeHead(r ? 206 : 200, { ...head, "content-length": length, ...(r ? { "content-range": `bytes ${start}-${end}/${size}` } : {}) }); res.end(); return true; }
      const wait = spend(addr, length);
      if (wait !== undefined) { const t = "download budget spent\n"; res.writeHead(429, { "content-type": "text/plain; charset=utf-8", "retry-after": String(wait), "content-length": Buffer.byteLength(t), ...common }); res.end(t); return true; }
      res.writeHead(r ? 206 : 200, { ...head, "content-length": length, ...(r ? { "content-range": `bytes ${start}-${end}/${size}` } : {}) });
      o.onBytes?.(length);
      const s = createReadStream(file, { start, end });
      s.on("error", () => res.destroy());
      s.pipe(res);
      return true;
    },
  };
}
