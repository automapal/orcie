// Tests for tools/check-no-vendor.mjs (node --test tools/check-no-vendor.test.mjs), byo-agents §9.8 test 2. [automapal-orcie-be-3]
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { CORE_FILES, stripComments, vendorHits } from "./check-no-vendor.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const script = fileURLToPath(new URL("./check-no-vendor.mjs", import.meta.url));
const check = (...files) => spawnSync(process.execPath, [script, ...files], { encoding: "utf8" });

test("the core files on this tree name no vendor outside comments", () => {
  for (const f of CORE_FILES) assert.deepEqual(vendorHits(readFileSync(join(root, f), "utf8")), [], f);
  const r = check();
  assert.equal(r.status, 0, r.stderr);
});

test("a planted if (cli === \"codex\") in a copy of each core file fails, with its line", () => {
  const dir = mkdtempSync(join(tmpdir(), "no-vendor-"));
  try {
    for (const f of CORE_FILES) {
      const src = readFileSync(join(root, f), "utf8");
      const lines = src.split("\n");
      const copy = join(dir, f.replace(/\//g, "_"));
      writeFileSync(copy, `${src}\nif (cli === "codex") { args.push("--json"); }\n`);
      const r = check(copy);
      assert.equal(r.status, 1, f);
      assert.match(r.stderr, new RegExp(`:${lines.length + 1}: names a vendor outside a comment: if \\(cli === "codex"\\)`));
      assert.match(r.stderr, /tools\/adapters\/<name>\.json/);
    }
  } finally { rmSync(dir, { recursive: true }); }
});

test("names in strings, identifiers and regexes fail; names in comments pass", () => {
  for (const bad of [
    'const cmd = "claude";',
    "const out = `codex-jsonl`;",
    "function parseGemini(x) { return x; }",
    "const base = 'https://api.openai.com/v1';",
    "if (/anthropic/.test(s)) x();",
    "spawn(\"dsh\", args);",
    'const r = x.output === "deepseek" ? 1 : 2;',
  ]) assert.equal(vendorHits(bad).length, 1, bad);
  for (const ok of [
    "// Claude Code, Codex and DeepSeek Harness ship as tools/adapters/*.json",
    "const a = 1; // was claude-json",
    "/* codex\n   gemini */ const b = 2;",
    "/** OpenAI */\nexport const c = 3;",
  ]) assert.deepEqual(vendorHits(ok), [], ok);
});

test("comment stripping keeps line numbers and does not take // in a string or regex for a comment", () => {
  assert.deepEqual(vendorHits("/* a\n b */\nconst x = \"codex\";"), [{ line: 3, text: 'const x = "codex";' }]);
  assert.equal(vendorHits('const u = "http://h/x"; const n = "claude";').length, 1);
  assert.equal(vendorHits("const re = /^\\/\\//; const n = 'gemini';").length, 1);
  assert.equal(vendorHits("const t = `a ${b} // c` + 'codex';").length, 1);
  assert.equal(stripComments("a // b\nc").split("\n").length, 2);
  assert.equal(vendorHits("const half = a / b; // claude\nconst k = c / d;").length, 0);
});
