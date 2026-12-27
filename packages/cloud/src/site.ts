// D74: the cloud serves the official website (`site/`) on its own host, so sign-in and the site share one origin and nothing
// sits between the browser and the cloud but the relay on the same machine. The files are read from one flat folder: no path
// from a request ever reaches the file system. #845: `watchSite` reads the folder again when its files change (a release
// deploys a new site/index.html), so a new page is served with no restart. Only regular files are served: a symlink in the
// folder is never followed (QA-1 on #845 r2), so a link to a file elsewhere on the VM can't be served. [automapal-orcie-be-2]
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface SiteFile { readonly body: Buffer; readonly type: string }
export type Site = ReadonlyMap<string, SiteFile>;
/** What the server serves the site from: a loaded `Site`, or a `watchSite` that follows the folder. */
export interface SiteSource { get(path: string): SiteFile | undefined }

const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8", css: "text/css; charset=utf-8", txt: "text/plain; charset=utf-8", svg: "image/svg+xml",
  png: "image/png", webp: "image/webp", ico: "image/x-icon", woff2: "font/woff2", xml: "application/xml",
};
/** Site files are at most this big each, and only this many are read. */
const MAX_FILE = 2 * 1024 * 1024;
const MAX_FILES = 200;

/** The site's files by request path (`/` is `index.html`, `/x` is `x.html`). Hidden files, folders and unknown types are left out. */
export function loadSite(dir: string): Site {
  return build(dir, files(dir));
}

/** The names `loadSite` may read, with each one's size and mtime (the folder's state, to tell when it changed). */
function files(dir: string): { name: string; type: string; size: number; mtimeMs: number }[] {
  const out: { name: string; type: string; size: number; mtimeMs: number }[] = [];
  for (const name of readdirSync(dir).sort()) {
    if (out.length >= MAX_FILES) break;
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) continue;
    const type = TYPES[name.slice(name.lastIndexOf(".") + 1).toLowerCase()];
    if (!type) continue;
    const st = lstatSync(join(dir, name)); // a symlink is not a file here
    if (!st.isFile() || st.size > MAX_FILE) continue;
    out.push({ name, type, size: st.size, mtimeMs: st.mtimeMs });
  }
  return out;
}

/**
 * #845: the site in `dir`, read again when it changes. At most once per `everyMs` (default 5 s), a request looks at the names,
 * sizes and mtimes of the folder's files; if any differ from the last read, the folder is read again. A read that fails (the
 * folder is gone, or a file went away mid-deploy) keeps the last good site and is tried again on the next look. rsync and
 * `mv` put a file in place by renaming a hidden temp file, and hidden names are never read, so a half-copied file isn't served.
 */
export function watchSite(dir: string, o: { everyMs?: number; nowMs?: () => number } = {}): SiteSource {
  const everyMs = o.everyMs ?? 5000, nowMs = o.nowMs ?? Date.now;
  const stamp = (l: ReturnType<typeof files>) => l.map((f) => `${f.name}\0${f.size}\0${f.mtimeMs}`).join("\n");
  let list = files(dir), seen = stamp(list), site = build(dir, list), next = nowMs() + everyMs;
  return {
    get(path) {
      if (nowMs() >= next) {
        next = nowMs() + everyMs;
        try {
          list = files(dir);
          const s = stamp(list);
          if (s !== seen) { site = build(dir, list); seen = s; }
        } catch { /* keep the last good site; seen is unchanged, so the next look tries again */ }
      }
      return site.get(path);
    },
  };
}

function build(dir: string, list: readonly { name: string; type: string }[]): Site {
  const out = new Map<string, SiteFile>();
  for (const { name, type } of list) {
    const body = readRegular(join(dir, name));
    if (body && body.length <= MAX_FILE) out.set(`/${name}`, { body, type });
  }
  const index = out.get("/index.html");
  if (index) out.set("/", index);
  // Old links drop ".html" (Pages served /privacy for /privacy.html), so answer both.
  for (const [p, f] of [...out]) if (p.endsWith(".html") && p !== "/index.html" && !out.has(p.slice(0, -5))) out.set(p.slice(0, -5), f);
  return out;
}

/**
 * The file's bytes, or undefined when it isn't a regular file. O_NOFOLLOW refuses a symlink even if one was swapped in after
 * `files` looked (a symlink there makes the open fail, so the whole read fails and the last good site stays).
 */
function readRegular(path: string): Buffer | undefined {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { return fstatSync(fd).isFile() ? readFileSync(fd) : undefined; } finally { closeSync(fd); }
}

/** The site's own headers: inline styles and data: images only, no scripts, no frames, no forms. */
export const SITE_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
