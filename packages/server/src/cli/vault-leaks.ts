// `orcie doctor --vault-leaks` (QA, 2026-12-05): is any vault password sitting in plain text in the data folder? It opens
// each secret in memory only, searches the files for it, and prints counts and places, never a secret, a service name next
// to a hit, or any part of a matching file. The browser profile is reported on its own line: Chrome's own password store
// may legitimately hold a copy after a sign-in.
import { readdirSync, readFileSync, lstatSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { openServerKey } from "../adapters/server-key.js";
import { openSqliteVault } from "../adapters/sqlite-vault.js";
import type { Deps } from "./ops.js";

/** Files bigger than this are skipped and reported as skipped (a disk image is never a log). */
const MAX_FILE = 256 * 1024 * 1024;

export interface LeakScan {
  /** Files read and searched outside the browser profiles. */
  readonly files: number;
  /** Relative paths outside the browser profiles holding at least one secret, with the number of different secrets found. */
  readonly hits: readonly { path: string; secrets: number }[];
  /** The same for the browser profiles (browser/<agent>/), reported apart. */
  readonly profileHits: readonly { path: string; secrets: number }[];
  /** Files not read: too big, or unreadable. */
  readonly skipped: number;
}

/** Whether a data-folder path is inside a browser profile: browser/<agent>/... (Chrome's own stores live there). */
export const inBrowserProfile = (rel: string): boolean => rel.split(sep)[0] === "browser";

/** Searches every regular file under `dir` (links are not followed) for any of `secrets`, as UTF-8 and as UTF-16LE. */
export function scanForSecrets(dir: string, secrets: readonly string[]): LeakScan {
  const needles = secrets.filter((s) => s.length >= 8).flatMap((s, i) => [{ i, b: Buffer.from(s, "utf8") }, { i, b: Buffer.from(s, "utf16le") }]);
  let files = 0, skipped = 0;
  const hits: { path: string; secrets: number }[] = [], profileHits: { path: string; secrets: number }[] = [];
  const walk = (d: string) => {
    let names: string[];
    try { names = readdirSync(d); } catch { skipped++; return; }
    for (const n of names) {
      const p = join(d, n);
      let st;
      try { st = lstatSync(p); } catch { skipped++; continue; }
      if (st.isDirectory()) { walk(p); continue; }
      if (!st.isFile()) continue;
      if (st.size > MAX_FILE) { skipped++; continue; }
      let buf: Buffer;
      try { buf = readFileSync(p); } catch { skipped++; continue; }
      const rel = relative(dir, p);
      const found = new Set<number>();
      for (const { i, b } of needles) if (!found.has(i) && buf.includes(b)) found.add(i);
      if (inBrowserProfile(rel)) { if (found.size) profileHits.push({ path: rel, secrets: found.size }); }
      else { files++; if (found.size) hits.push({ path: rel, secrets: found.size }); }
    }
  };
  walk(dir);
  return { files, hits, profileHits, skipped };
}

/** The command: 0 when no secret is found outside the browser profiles, 1 when one is, 2 when the vault can't be opened. */
export function vaultLeaks(d: Deps, env: NodeJS.ProcessEnv = process.env): number {
  let secrets: string[];
  try {
    const key = openServerKey({ dataDir: d.dataDir, ...(env["ORCIE_SERVER_KEY"] ? { envKey: env["ORCIE_SERVER_KEY"] } : {}) });
    const vault = openSqliteVault({ dataDir: d.dataDir, workspaceId: d.workspaceId, serverKey: key });
    try {
      secrets = [];
      for (const e of vault.list()) { try { secrets.push(vault.secretFor(e.id)); } catch { /* unreadable: never handed out */ } }
    } finally { vault.close(); }
  } catch (e) {
    d.log(`Vault leak check: could not open the vault (${e instanceof Error ? e.message : "error"}).`);
    return 2;
  }
  const usable = secrets.filter((s) => s.length >= 8).length;
  if (usable === 0) { d.log("Vault leak check: no vault password of 8 or more characters to look for."); return 0; }
  // The vault's own files hold the sealed secrets, never plain ones; they are searched like any other file.
  const r = scanForSecrets(d.dataDir, secrets);
  d.log(`Vault leak check: ${usable} password(s) searched for in ${r.files} file(s) of ${d.dataDir}${r.skipped ? ` (${r.skipped} skipped: too big or unreadable)` : ""}.`);
  if (r.hits.length === 0) d.log("  Outside the browser profiles: none found.");
  else for (const h of r.hits) d.log(`  FOUND: ${h.path} holds ${h.secrets} vault password(s) in plain text.`);
  d.log(r.profileHits.length === 0 ? "  Browser profiles: none found."
    : `  Browser profiles: ${r.profileHits.length} file(s) hold a vault password (Chrome's own password store may keep one after a sign-in).`);
  return r.hits.length ? 1 : 0;
}
