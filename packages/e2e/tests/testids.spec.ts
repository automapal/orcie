import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";

// Spec 08 §1.2 lists the test ids the web app keeps stable. Every id the e2e suite relies on must be in that list
// (or in the 2FA test file the section points to), so a rename can never silently break a test. No server needed.
const ROOT = path.resolve(__dirname, "../../..");
const spec = fs.readFileSync(path.join(ROOT, "docs/spec", fs.readdirSync(path.join(ROOT, "docs/spec")).find((f) => f.startsWith("08-"))!), "utf8");
const listed = new Set([...spec.matchAll(/`([a-z0-9][a-z0-9-]*)`/g)].map((m) => m[1]!));
// An id written as `name-<id>` stands for that name with any provider or agent id in place of `<id>`.
const patterns = [...spec.matchAll(/`([a-z0-9][a-z0-9-]*)-<id>`/g)].map((m) => new RegExp(`^${m[1]}-[a-z0-9][a-z0-9_]*$`));
const isListed = (id: string) => listed.has(id) || patterns.some((re) => re.test(id));

test("every test id the e2e suite uses is listed in spec 08 §1.2", () => {
  const dir = __dirname;
  const used = new Map<string, string>();
  for (const f of fs.readdirSync(dir).filter((n) => n.endsWith(".spec.ts") && !n.startsWith("twofa") && n !== "testids.spec.ts")) {
    const src = fs.readFileSync(path.join(dir, f), "utf8");
    // Only real ids: a template expression inside a spec's own page.evaluate (`data-testid="${id}"`) is not an id.
    for (const m of src.matchAll(/getByTestId\(\s*"([a-z0-9][a-z0-9-]*)"|data-testid="([a-z0-9][a-z0-9-]*)"/g)) used.set((m[1] ?? m[2])!, f);
  }
  expect(used.size).toBeGreaterThan(20);
  const missing = [...used].filter(([id]) => !isListed(id)).map(([id, f]) => `${id} (${f})`);
  expect(missing, "add these to spec 08 §1.2, or stop using them").toEqual([]);
});
