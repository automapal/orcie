import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

test("no tracked text file contains an unresolved merge-conflict marker", () => {
  const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0").filter((f) => f && !/\.(png|jpe?g|gif|ico|woff2?|pdf|zip|gz|bin|js\.map)$/i.test(f) && !f.startsWith("web/vendor/") && !f.startsWith("node_modules/"));
  const bad: string[] = [];
  for (const f of files) { let t: string; try { t = readFileSync(f, "utf8"); } catch { continue; } if (/^(<<<<<<< |>>>>>>> )/m.test(t) || (/^<<<<<<< /m.test(t) && /^=======$/m.test(t))) bad.push(f); }
  assert.deepEqual(bad, [], `conflict markers in: ${bad.join(", ")}`);
});
