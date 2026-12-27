// [automapal-orcie-be-3] #635 (reopened): keep the owner's sign-in across a Chromium restart.
// The idle sweep removes the sidecar (cleanly since #663) and the next lease starts a new Chromium on the same profile. Chromium
// then deletes every session-only cookie (no Expires), which is what many sign-ins use (Google's among them), while persistent
// cookies survive: "cookies are there but I'm signed out". Chromium keeps session cookies only when the profile restores the last
// session on start ("Continue where you left off", session.restore_on_startup = 1). So before each start we set that preference
// and drop the saved session (Default/Sessions), so no old tabs or their form state come back (D67): only about:blank opens.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";

/** Chromium's value for "Continue where you left off". */
export const RESTORE_LAST_SESSION = 1;

/** Before a Chromium start on `profile`: keep its session cookies, restore no tabs. Never throws; returns what it did. */
export function keepSessionCookies(profile) {
  const dir = `${profile}/Default`, file = `${dir}/Preferences`;
  let prefs = {};
  try {
    const j = JSON.parse(readFileSync(file, "utf8"));
    if (j && typeof j === "object" && !Array.isArray(j)) prefs = j;
  } catch { /* none yet, or unreadable: start from empty, Chromium fills in the rest */ }
  const session = prefs.session && typeof prefs.session === "object" && !Array.isArray(prefs.session) ? prefs.session : {};
  let wrote = false;
  if (session.restore_on_startup !== RESTORE_LAST_SESSION) {
    prefs.session = { ...session, restore_on_startup: RESTORE_LAST_SESSION };
    try {
      // One level at a time, not { recursive: true }: that never returns on some paths (seen under /proc on Node 24), and a
      // hang here would keep Chromium from starting at all. Only these two levels are ours; /browser is the mount.
      for (const d of [profile, dir]) { try { mkdirSync(d, { mode: 0o700 }); } catch (e) { if (e?.code !== "EEXIST") throw e; } }
      const tmp = `${file}.orcie-tmp`;
      writeFileSync(tmp, JSON.stringify(prefs), { mode: 0o600 });
      renameSync(tmp, file);
      wrote = true;
    } catch { /* a read-only profile: Chromium starts as before */ }
  }
  try { rmSync(`${dir}/Sessions`, { recursive: true, force: true }); } catch { /* none */ }
  return { wrote };
}
