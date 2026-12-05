// Which build this page is, so it can tell when the server runs a newer one (after an update an open tab still runs the old
// page). The commit is stamped at build time (vite.config.ts); "" when unknown (tests, a build without git), and then the page
// never offers a reload.
import type { AppVersion } from "./api";

declare const __ORCIE_WEB_COMMIT__: string;
export const WEB_COMMIT: string = typeof __ORCIE_WEB_COMMIT__ === "string" ? __ORCIE_WEB_COMMIT__ : "";

/** The server runs a different commit than this page was built from (both known). `build` is the server's short commit. */
export function pageIsStale(v: AppVersion | undefined, page: string): boolean {
  const server = v?.build;
  return !!server && page.length >= 7 && !page.startsWith(server);
}
