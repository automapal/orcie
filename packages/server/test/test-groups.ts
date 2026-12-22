// #680 slice 1 [automapal-orcie-be-2]: packages/server/test is one flat folder, so the root vitest.config.mts splits it into three
// projects that can run on their own (tools/test-target.sh), until step 4 moves the files into leaf folders:
//   server/peers      c3-* and c4-* (peers, cloud chat): the slowest, most load-sensitive files, the first to move out
//   server/listeners  every other file that starts a server or a real listener
//   server/units      the rest: stores, parsers and pure functions, no listener
// Each file is in exactly one group (test/test-groups.test.ts). A new file joins a group by its name and content, with no list to edit.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type ServerGroup = "peers" | "listeners" | "units";
export const SERVER_GROUPS: readonly ServerGroup[] = ["peers", "listeners", "units"];

const LISTENS = /\bstartServer\b|\bcreateServer\(|\.listen\(/;

export function groupOf(file: string, src: string): ServerGroup {
  if (/^c[34]-/.test(file)) return "peers";
  return LISTENS.test(src) ? "listeners" : "units";
}

/** The test files of each group, as paths relative to packages/server (vitest's `include` for that project). */
export function serverTestGroups(serverDir: string): Record<ServerGroup, string[]> {
  const out: Record<ServerGroup, string[]> = { peers: [], listeners: [], units: [] };
  const testDir = join(serverDir, "test");
  for (const f of readdirSync(testDir).filter((f) => f.endsWith(".test.ts")).sort()) {
    out[groupOf(f, readFileSync(join(testDir, f), "utf8"))].push(`test/${f}`);
  }
  return out;
}
