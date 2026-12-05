// Which Orcie is running (owner only, from GET /api/status) and which build this page is. After an update the server runs a
// new commit while an open tab still runs the old page; the page then offers a reload instead of misbehaving quietly.
declare const __ORCIE_WEB_COMMIT__: string;

/** The commit this page was built from, or "" when unknown (tests, a build without git). */
export const WEB_COMMIT: string = typeof __ORCIE_WEB_COMMIT__ === "string" ? __ORCIE_WEB_COMMIT__ : "";

export interface RunningVersion {
  /** "0.0.52", or "0.0.0" in a clone. */
  readonly version: string;
  /** The commit from the build id ("<version>+<commit>" or "dev+<commit>"); "" when the server has none ("dev"). */
  readonly commit: string;
  /** True for a release, false for a clone or a dev server. */
  readonly release: boolean;
}

export function runningVersion(version: string | undefined, build: string | undefined): RunningVersion | undefined {
  if (version === undefined || build === undefined) return undefined;
  const [head, commit] = build.split("+");
  const ok = commit !== undefined && /^[0-9a-f]{7,40}$/.test(commit);
  return { version, commit: ok ? commit : "", release: head !== "dev" && head === version && version !== "0.0.0" };
}

const short = (c: string) => c.slice(0, 7);

/** One line for the sidebar: "Orcie 0.0.52 (a1b2c3d)", "Orcie dev (a1b2c3d)", or "Orcie dev". */
export function versionLine(v: RunningVersion): string {
  const name = v.release ? `Orcie ${v.version}` : "Orcie dev";
  return v.commit ? `${name} (${short(v.commit)})` : name;
}

/** The server runs a different commit than this page was built from (both known): a reload gets the new page. */
export function pageIsStale(v: RunningVersion | undefined, page: string): boolean {
  return !!v && v.commit !== "" && page !== "" && !v.commit.startsWith(page) && !page.startsWith(v.commit);
}

export { short as shortCommit };
