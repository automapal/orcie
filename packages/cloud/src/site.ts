// D74: the cloud serves the official website (`site/`) on its own host, so sign-in and the site share one origin and nothing
// sits between the browser and the cloud but the relay on the same machine. The files are read once at start, from one flat
// folder: no path from a request ever reaches the file system.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export interface SiteFile { readonly body: Buffer; readonly type: string }
export type Site = ReadonlyMap<string, SiteFile>;

const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8", css: "text/css; charset=utf-8", txt: "text/plain; charset=utf-8", svg: "image/svg+xml",
  png: "image/png", webp: "image/webp", ico: "image/x-icon", woff2: "font/woff2", xml: "application/xml",
};
/** Site files are at most this big each, and only this many are read. */
const MAX_FILE = 2 * 1024 * 1024;
const MAX_FILES = 200;

/** The site's files by request path (`/` is `index.html`, `/x` is `x.html`). Hidden files, folders and unknown types are left out. */
export function loadSite(dir: string): Site {
  const out = new Map<string, SiteFile>();
  for (const name of readdirSync(dir).sort()) {
    if (out.size >= MAX_FILES) break;
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) continue;
    const type = TYPES[name.slice(name.lastIndexOf(".") + 1).toLowerCase()];
    const path = join(dir, name);
    const st = statSync(path);
    if (!type || !st.isFile() || st.size > MAX_FILE) continue;
    out.set(`/${name}`, { body: readFileSync(path), type });
  }
  const index = out.get("/index.html");
  if (index) out.set("/", index);
  // Old links drop ".html" (Pages served /privacy for /privacy.html), so answer both.
  for (const [p, f] of [...out]) if (p.endsWith(".html") && p !== "/index.html" && !out.has(p.slice(0, -5))) out.set(p.slice(0, -5), f);
  return out;
}

/** The site's own headers: inline styles and data: images only, no scripts, no frames, no forms. */
export const SITE_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
