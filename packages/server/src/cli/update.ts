// D121: `orcie update` and the daily update check. An npm install (`npm i -g @automapal/orcie`) updates itself with npm; every other kind
// of install is told the command that updates it (brew, the Linux installer, a server install, a clone).
// The data folder lives outside the package (the `orcie` wrapper sets it when a RELEASE file is present), so npm replacing the
// package folder never touches it.
import { basename, dirname, join } from "node:path";

export type InstallKind = "npm" | "brew" | "server" | "release" | "clone";

/** The npm package name (`orcie` itself was refused by the registry as too close to `once`). */
export const NPM_NAME = "@automapal/orcie";

/** Only plain x.y.z versions are ever compared or passed to npm: a registry answer of any other shape is ignored. */
const VERSION = /^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$/;
export const validVersion = (v: unknown): v is string => typeof v === "string" && VERSION.test(v);

/** a > b, both x.y.z. */
export function newer(a: string, b: string): boolean {
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (x[i]! !== y[i]!) return x[i]! > y[i]!;
  return false;
}

export interface KindProbe {
  readonly root: string;
  readonly exists: (p: string) => boolean;
  readonly read: (p: string) => string | undefined;
  readonly serverEnv: string;
}

export function installKind(p: KindProbe): InstallKind {
  if (p.exists(p.serverEnv)) return "server";
  if (!p.exists(join(p.root, "RELEASE"))) return "clone";
  try { if ((JSON.parse(p.read(join(p.root, "package.json")) ?? "") as { name?: unknown }).name === NPM_NAME) return "npm"; } catch { /* not npm */ }
  if (p.root.split(/[\\/]/).includes("Caskroom")) return "brew";
  return "release";
}

/** The npm prefix a global install lives under: <prefix>/lib/node_modules/@automapal/orcie, or <prefix>\node_modules\@automapal\orcie on Windows. */
export function npmPrefixOf(root: string, platform: NodeJS.Platform): string | undefined {
  const scope = dirname(root);
  if (basename(root) !== "orcie" || basename(scope) !== "@automapal" || basename(dirname(scope)) !== "node_modules") return undefined;
  const above = dirname(dirname(scope));
  if (platform === "win32") return above;
  return basename(above) === "lib" ? dirname(above) : undefined;
}

/** The current version: the first line of RELEASE. */
export function currentVersion(read: (p: string) => string | undefined, root: string): string | undefined {
  const v = (read(join(root, "RELEASE")) ?? "").split("\n")[0]?.trim();
  return validVersion(v) ? v : undefined;
}

export interface UpdateDeps {
  readonly kind: InstallKind;
  readonly root: string;
  readonly platform: NodeJS.Platform;
  readonly current: string | undefined;
  /** The registry's `latest` for @automapal/orcie (npm view), or undefined when it can't be read. */
  readonly latest: () => Promise<string | undefined>;
  /** npm install -g --prefix <prefix> @automapal/orcie@<version>; the exit code. */
  readonly install: (prefix: string, version: string) => Promise<number>;
  readonly running: () => Promise<boolean>;
  /** `orcie restart` by the stable launcher, so the new version's code restarts the server. */
  readonly restart: () => Promise<number>;
  /** After a restart: the server answers its health check and runs (polls for a while). */
  readonly healthy: () => Promise<boolean>;
  /** `brew upgrade --cask orcie`; the exit code. */
  readonly brewUpgrade: () => Promise<number>;
  readonly writeCache: (c: UpdateCache) => void;
  readonly now: () => number;
  readonly log: (line: string) => void;
}

const OTHER: Record<Exclude<InstallKind, "npm" | "brew">, string> = {
  server: "This is a server install. Update it with: sudo orcie upgrade",
  release: "Run the install command again to update this Orcie.",
  clone: "This Orcie runs from a source checkout. Update it with: git pull && ./orcie up",
};

export async function update(d: UpdateDeps, o: { check?: boolean } = {}): Promise<number> {
  if (d.kind === "brew") {
    if (o.check) { d.log("This Orcie was installed with Homebrew; `orcie update` runs: brew upgrade --cask orcie"); return 0; }
    return d.brewUpgrade();
  }
  if (d.kind !== "npm") { d.log(OTHER[d.kind]); return o.check ? 0 : 1; }
  const prefix = npmPrefixOf(d.root, d.platform);
  if (!prefix) { d.log("This npm copy of Orcie is not a global install (npm i -g @automapal/orcie), so it can't update itself."); return 1; }
  const latest = await d.latest();
  if (!latest) { d.log("Could not read the newest version from the npm registry. Check the connection and try again."); return 1; }
  d.writeCache({ checkedAt: d.now(), latest });
  const current = d.current ?? "0.0.0";
  if (!newer(latest, current)) { d.log(`Orcie ${current} is the newest version.`); return 0; }
  if (o.check) { d.log(`Orcie ${latest} is available (this is ${current}). Update with: orcie update`); return 0; }
  d.log(`Updating Orcie ${current} to ${latest} ...`);
  const rc = await d.install(prefix, latest);
  if (rc !== 0) { d.log(`npm could not install ${NPM_NAME}@${latest} (exit ${rc}); Orcie ${current} is unchanged.`); return rc; }
  d.log(`Orcie ${latest} is installed. Your data is kept.`);
  if (!(await d.running())) return 0;
  d.log("Restarting Orcie on the new version once no agent is working ...");
  const restarted = await d.restart();
  if (await d.healthy()) {
    if (restarted === 0) { d.log(`Orcie ${latest} is running.`); return 0; }
    // A restart that didn't happen (agents still working past the wait) leaves the old server up: nothing to put back.
    d.log(`Orcie ${latest} is installed but the server was not restarted yet. Run \`orcie restart\` when the agents are done.`);
    return restarted;
  }
  // The new version didn't come up: put the previous one back (by version from the registry, so npm checks its hash again).
  if (!d.current) { d.log(`Orcie ${latest} did not start, and the previous version isn't known, so it can't be put back. See: orcie logs`); return 1; }
  d.log(`Orcie ${latest} did not start. Putting ${current} back ...`);
  if ((await d.install(prefix, current)) !== 0) { d.log(`npm could not reinstall ${NPM_NAME}@${current}. Install it with: npm i -g ${NPM_NAME}@${current}`); return 1; }
  if ((await d.restart()) === 0 && (await d.healthy())) { d.log(`Orcie ${current} is running again. ${latest} is not installed; see: orcie logs`); return 1; }
  d.log(`Orcie ${current} is reinstalled but did not start either. See: orcie doctor`);
  return 1;
}

// The daily check: `orcie up` and `orcie status` print one line from the cache, and refresh it in the background at most once a
// day, so no command ever waits on the registry. ORCIE_NO_UPDATE_CHECK=1 turns it off.
export interface UpdateCache { readonly checkedAt: number; readonly latest: string }
export const CHECK_EVERY_MS = 24 * 3_600_000;
export const cacheFile = (dataDir: string) => join(dataDir, "update-check.json");

export function parseCache(text: string | undefined): UpdateCache | undefined {
  try {
    const j = JSON.parse(text ?? "") as { checkedAt?: unknown; latest?: unknown };
    if (typeof j.checkedAt === "number" && Number.isFinite(j.checkedAt) && validVersion(j.latest)) return { checkedAt: j.checkedAt, latest: j.latest };
  } catch { /* none */ }
  return undefined;
}

export interface NoticeDeps {
  readonly kind: InstallKind;
  readonly current: string | undefined;
  readonly disabled: boolean;
  readonly cache: UpdateCache | undefined;
  readonly now: () => number;
  /** Starts the detached refresh; never awaited. */
  readonly refresh: () => void;
  readonly log: (line: string) => void;
}

export function updateNotice(d: NoticeDeps): void {
  if (d.kind !== "npm" || d.disabled || !d.current) return;
  const c = d.cache;
  if (!c || d.now() - c.checkedAt >= CHECK_EVERY_MS || c.checkedAt > d.now()) d.refresh();
  if (c && newer(c.latest, d.current)) d.log(`Orcie ${c.latest} is available (this is ${d.current}). Update with: orcie update`);
}

/**
 * After a restart: true once the server's health endpoint has answered on `stable` polls in a row, so a server that starts and
 * then crashes doesn't pass. Gives up after `tries` polls.
 */
export async function waitHealthy(probe: () => Promise<boolean>, sleep: (ms: number) => Promise<void>, o: { tries?: number; stable?: number; everyMs?: number } = {}): Promise<boolean> {
  const tries = o.tries ?? 30, stable = o.stable ?? 3, every = o.everyMs ?? 2_000;
  let ok = 0;
  for (let i = 0; i < tries; i++) {
    ok = (await probe()) ? ok + 1 : 0;
    if (ok >= stable) return true;
    await sleep(every);
  }
  return false;
}

/** D121: what `GET /api/update` tells the owner. Only npm and brew installs are checked; brew runs `brew upgrade` for it. */
export interface UpdateInfo {
  readonly checked: boolean;
  readonly current?: string;
  readonly latest?: string;
  readonly available: boolean;
  /** The command that updates this install, when an update is available. */
  readonly command?: string;
  readonly checkedAt?: string;
}

export const checksUpdates = (kind: InstallKind) => kind === "npm" || kind === "brew";

export function updateInfo(kind: InstallKind, current: string | undefined, cache: UpdateCache | undefined, disabled: boolean): UpdateInfo {
  if (!checksUpdates(kind) || disabled || !current) return { checked: false, ...(current ? { current } : {}), available: false };
  if (!cache) return { checked: false, current, available: false };
  const available = newer(cache.latest, current);
  return { checked: true, current, latest: cache.latest, available, ...(available ? { command: "orcie update" } : {}), checkedAt: new Date(cache.checkedAt).toISOString() };
}

/**
 * The server's side of the daily check: every hour it looks at the cache and, when it is a day old (or missing), starts the
 * detached refresh. Returns the stop function. Nothing runs for installs that aren't checked or when turned off.
 */
export function startUpdateChecks(d: {
  readonly kind: InstallKind; readonly disabled: boolean; readonly cache: () => UpdateCache | undefined; readonly now: () => number;
  readonly refresh: () => void; readonly every: (fn: () => void, ms: number) => () => void;
}): () => void {
  if (!checksUpdates(d.kind) || d.disabled) return () => {};
  const tick = () => { const c = d.cache(); if (!c || d.now() - c.checkedAt >= CHECK_EVERY_MS || c.checkedAt > d.now()) d.refresh(); };
  tick();
  return d.every(tick, 3_600_000);
}
