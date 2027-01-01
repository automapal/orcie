// #1464 criterion 3, server side [automapal-orcie-be]: tool, MCP and sidecar errors and setup-log lines that reach an owner or an agent
// say "plugin", not "connector" (lead ruling, Q87). Code names, credential kinds, audit kinds, error codes, API paths and SQL keep
// their names, so only prose (a quoted string with a space in it, outside ${...}) is checked.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../../..", import.meta.url));
const DIRS = ["packages/server/src", "packages/agent/src", "packages/relay/src"];
const WORD = /(?<![-_/.\w$])[Cc]onnectors?(?![-_\w.(])/;
const LIT = /"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g;
const SQL = /\b(SELECT|INSERT|DELETE|UPDATE|PRAGMA|ALTER|CREATE)\b/;
// Not plugin text: the request-body shape names the API key, and the #229 web-service connectors (connected agents) are another feature.
const KEEP = [
  "packages/server/src/adapters/http/server.ts: \"send {connectors: [{server",
  "packages/server/src/adapters/connected-provider.ts: \"connected agent has no connector\"",
  "packages/server/src/ports.ts: `connector ${code}",
];

const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(n) ? [p] : [];
});

const proseHits = (file: string, src: string): string[] => src.split("\n").flatMap((line) => {
  const t = line.trim();
  if (t.startsWith("//") || t.startsWith("*") || t.startsWith("/*") || t.startsWith("import ")) return [];
  return (line.match(LIT) ?? []).filter((s) => / /.test(s) && !SQL.test(s) && WORD.test(s.replace(/\$\{[^}]*\}/g, ""))).map((s) => `${file}: ${s}`);
});

describe("#1464 criterion 3: server messages say plugin", () => {
  it("no error, tool result or setup line in server, agent or relay says connector", () => {
    const hits = DIRS.flatMap((d) => files(join(ROOT, d))).flatMap((f) => proseHits(relative(ROOT, f), readFileSync(f, "utf8")))
      .filter((h) => !KEEP.some((k) => h.startsWith(k)));
    expect(hits).toEqual([]);
  });

  it("the kept strings are still there, so the allowlist isn't stale", () => {
    const all = DIRS.flatMap((d) => files(join(ROOT, d))).flatMap((f) => proseHits(relative(ROOT, f), readFileSync(f, "utf8")));
    for (const k of KEEP) expect(all.some((h) => h.startsWith(k)), k).toBe(true);
  });

  it("the guard catches the word in prose and leaves names, codes and paths alone", () => {
    expect(proseHits("f", `throw new Error("the connector did not answer");`)).toHaveLength(1);
    expect(proseHits("f", "d.log(`Connectors for ${name} failed`);")).toHaveLength(1);
    expect(proseHits("f", `send(res, 502, { error: "the plugin did not answer", code: "connector_failed" });`)).toEqual([]);
    expect(proseHits("f", `x("change it with PATCH /api/mcp-connectors/:name", \`\${connectors.get(a)} ok\`);`)).toEqual([]);
    expect(proseHits("f", `q("SELECT * FROM connectors WHERE id=?");`)).toEqual([]);
    expect(proseHits("f", `// the connector did not answer`)).toEqual([]);
  });
});
