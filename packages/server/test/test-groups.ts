// #680 slice 1 [automapal-orcie-be-2]: packages/server/test is one flat folder, so the root vitest.config.mts splits it into three
// projects that can run on their own (tools/test-target.sh), until step 4 moves the files into leaf folders:
//   server/peers      test/peers/ (c3-* and c4-*: peers, cloud chat), the first folder moved out of the flat test/ (#680 step 4,
//                     [automapal-orcie-fe-2]); a file there may import only that folder, src/ and test-support/ (tools/check-test-imports.sh)
//   server/listeners  every flat test/ file that starts a server or a real listener
//   server/units      the rest of the flat test/: stores, parsers and pure functions, no listener
// Each file is in exactly one group (test/test-groups.test.ts). A new file joins a group by its folder, or (in the flat test/) by
// its content, with no list to edit.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type ServerGroup = "peers" | "listeners" | "units";
export const SERVER_GROUPS: readonly ServerGroup[] = ["peers", "listeners", "units"];

const LISTENS = /\bstartServer\b|\bcreateServer\(|\.listen\(/;

/** The group of a file in the flat test/ folder, by what it does (a folder's files are that folder's group). */
export function groupOf(src: string): Exclude<ServerGroup, "peers"> {
  return LISTENS.test(src) ? "listeners" : "units";
}

/** The test files of each group, as paths relative to packages/server (vitest's `include` for that project). */
export function serverTestGroups(serverDir: string): Record<ServerGroup, string[]> {
  const out: Record<ServerGroup, string[]> = { peers: [], listeners: [], units: [] };
  const testDir = join(serverDir, "test");
  const tests = (dir: string) => readdirSync(dir).filter((f) => f.endsWith(".test.ts")).sort();
  for (const f of tests(testDir)) out[groupOf(readFileSync(join(testDir, f), "utf8"))].push(`test/${f}`);
  for (const f of tests(join(testDir, "peers"))) out.peers.push(`test/peers/${f}`);
  return out;
}
