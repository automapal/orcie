// §13 check 16: the C3 code reads time only through the injected clock, so tests that move the clock see every decision.
// Author: automapal-orcie-be.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const src = join(dirname(fileURLToPath(import.meta.url)), "../../src");
const C3_FILES = ["adapters/peer-link.ts", "adapters/sqlite-shared-agents.ts", "adapters/sqlite-remote-dms.ts", "domain/shared-agent-dm.ts", "domain/shared-agent-link.ts"];

it.each(C3_FILES)("%s never reads the system clock directly", (f) => {
  const code = readFileSync(join(src, f), "utf8").split("\n").filter((l) => !l.trim().startsWith("//"));
  const hits = code.map((l, i) => [i + 1, l] as const).filter(([, l]) => /\bDate\.now\s*\(|\bnew Date\(\s*\)/.test(l));
  expect(hits).toEqual([]);
});
