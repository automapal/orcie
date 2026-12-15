import { existsSync, realpathSync, statSync } from "node:fs";
import { sep } from "node:path";
import { hashedAsset } from "@orcie/relay";

/** The encodings the web build writes beside each hashed asset (apps/web/vite.config.ts), best first. */
export type StaticEncoding = "br" | "gzip";
const SUFFIX: Record<StaticEncoding, string> = { br: ".br", gzip: ".gz" };

/**
 * The best encoding the client accepts, from its Accept-Encoding header, honouring q-values: "br;q=0" refuses br, "*" covers what
 * is not named, and among equal q-values br wins over gzip. undefined means send the file as it is.
 */
export function pickEncoding(header: string | string[] | undefined): StaticEncoding | undefined {
  const raw = Array.isArray(header) ? header.join(",") : header ?? "";
  const q = new Map<string, number>();
  for (const part of raw.split(",")) {
    const [rawName, ...params] = part.toLowerCase().split(";");
    const name = rawName?.trim();
    if (!name) continue;
    let value = 1;
    for (const p of params) {
      const m = /^\s*q\s*=(.*)$/.exec(p);
      // RFC 9110 qvalue: 0 to 1 with up to three decimals. A malformed one counts as a refusal, never as q=1.
      if (m) value = /^\s*(0(\.\d{0,3})?|1(\.0{0,3})?)\s*$/.test(m[1]!) ? Number(m[1]) : 0;
    }
    if (!q.has(name)) q.set(name, value);
  }
  const qOf = (e: StaticEncoding) => q.get(e) ?? (e === "gzip" ? q.get("x-gzip") : undefined) ?? q.get("*") ?? 0;
  let best: StaticEncoding | undefined;
  for (const e of ["br", "gzip"] as const) if (qOf(e) > 0 && (best === undefined || qOf(e) > qOf(best))) best = e;
  return best;
}

/**
 * A content-hashed build file, which never changes under the same name: the same rule the relay uses (Vite's `name-HASH.ext`
 * under /assets/). A file put in /assets/ by hand without a hash is not cached for a year (QA on #126).
 */
export const isHashedAsset = (path: string): boolean => hashedAsset(path);

/**
 * Cache-Control for a static file: hashed assets are kept a year and never revalidated; everything else (index.html, the icons,
 * the manifest) is checked every time, so a new build shows on the next load. The API and downloads keep no-store (elsewhere).
 */
export const staticCacheControl = (path: string): string => (isHashedAsset(path) ? "public, max-age=31536000, immutable" : "no-cache");

/**
 * The precompressed file beside `file` for `enc`, when the build wrote one and it really lies under `webRoot` (a symlink out of
 * the folder is refused, like the plain file). `file` must already be a realpath under `webRoot`.
 */
export function precompressed(webRoot: string, file: string, enc: StaticEncoding): string | undefined {
  const candidate = file + SUFFIX[enc];
  try {
    if (!existsSync(candidate) || !statSync(candidate).isFile()) return undefined;
    const real = realpathSync.native(candidate);
    return real.startsWith(webRoot + sep) ? real : undefined;
  } catch { return undefined; }
}
