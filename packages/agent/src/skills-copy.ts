// #855 [automapal-orcie-be]: the owner's skills for the Codex and Gemini runners. The server mounts the same read-only snapshot
// as for Claude (SKILLS_DIR, `skills/<name>/…`); these CLIs read skills from their own home, which the agent can write, so the
// turn's skills are copied there fresh before every start and every other copy is removed first, whatever the agent left.
import { chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SKILLS_DIR, validSkills } from "./claude.js";

/** Removes a tree even where an earlier copy left read-only folders (0500). Never follows a link. */
export function removeTree(p: string): void {
  let st;
  try { st = lstatSync(p); } catch { return; }
  if (st.isDirectory()) {
    try { chmodSync(p, 0o700); } catch { /* rmSync reports it */ }
    for (const n of readdirSync(p)) removeTree(join(p, n));
  }
  rmSync(p, { recursive: true, force: true });
}

/** What a copy never takes: hooks and MCP config (they would run outside the hook's gate), and anything not a file or folder. */
const DROPPED = new Set(["hooks", "hooks.json", ".mcp.json"]);

function copyReadOnly(from: string, to: string): void {
  mkdirSync(to, { mode: 0o700 });
  for (const n of readdirSync(from)) {
    if (DROPPED.has(n)) continue;
    const src = join(from, n), dst = join(to, n), st = lstatSync(src);
    if (st.isDirectory()) copyReadOnly(src, dst);
    else if (st.isFile()) writeFileSync(dst, readFileSync(src), { mode: 0o400, flag: "wx" });
    // links and the rest are skipped (the snapshot holds none; a copy never follows one)
  }
  chmodSync(to, 0o500);
}

/**
 * Copies the turn's skills from the snapshot (`<src>/skills/<name>`) into `dest/<name>`, files 0400 and folders 0500. `dest` is
 * removed first and, with no skills, left absent. A name missing from the snapshot is skipped. Throws on a malformed list.
 */
export function copyTurnSkills(dest: string, skills: readonly string[] | undefined, src = SKILLS_DIR): number {
  if (skills !== undefined && !validSkills(skills)) throw new Error("invalid skills");
  removeTree(dest);
  try { lstatSync(dest); throw new Error("refused: an old skills folder could not be removed"); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
  if (!skills?.length) return 0;
  mkdirSync(dest, { recursive: true, mode: 0o700 });
  let n = 0;
  for (const name of skills) {
    const from = join(src, "skills", name);
    let st;
    try { st = lstatSync(from); } catch { continue; }
    if (!st.isDirectory()) continue;
    copyReadOnly(from, join(dest, name));
    n++;
  }
  return n;
}
