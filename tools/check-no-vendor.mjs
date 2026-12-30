// No vendor code in core (docs/design/byo-agents.md §9.8, test 2). [automapal-orcie-be-3]
// The external runner and the /x/v1 handler name no agent vendor outside comments: what a CLI is lives in
// tools/adapters/<name>.json, loaded through the same validateAdapter path as a user's file. A vendor name in a string,
// an identifier or a branch (`if (cli === "codex")`) fails; one in a // or /* */ comment passes.
// Usage: node tools/check-no-vendor.mjs [file ...]   (no files: the two core files below). Exit 1 on a hit.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { relative } from "node:path";

const root = fileURLToPath(new URL("..", import.meta.url));
export const CORE_FILES = ["tools/orcie-external.mjs", "packages/server/src/adapters/http/external-api.ts"];
export const VENDOR = /claude|codex|deepseek|\bdsh\b|gemini|anthropic|openai|\bgpt\b/i;

/** The source with every comment replaced by spaces (newlines kept, so line numbers stay). Strings, template literals and
 *  regular expression literals are skipped over, so a `//` inside "http://…" or /\/\// is not taken for a comment. */
export function stripComments(src) {
  let out = "";
  let i = 0;
  let prev = ""; // the last significant character outside a comment, to tell a regex literal from a division
  const blank = (s) => s.replace(/[^\n]/g, " ");
  while (i < src.length) {
    const c = src[i], d = src[i + 1];
    if (c === "/" && d === "/") {
      const end = src.indexOf("\n", i);
      const stop = end < 0 ? src.length : end;
      out += blank(src.slice(i, stop)); i = stop; continue;
    }
    if (c === "/" && d === "*") {
      const end = src.indexOf("*/", i + 2);
      const stop = end < 0 ? src.length : end + 2;
      out += blank(src.slice(i, stop)); i = stop; continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      while (j < src.length && src[j] !== c) { if (src[j] === "\\") j++; else if (c !== "`" && src[j] === "\n") break; j++; }
      out += src.slice(i, j + 1); i = j + 1; prev = c; continue;
    }
    if (c === "/" && (prev === "" || /[(,=:[!&|?{};+\-*%<>~^]/.test(prev) || /\b(return|typeof|case|else|in|of|void|yield|await)\s*$/.test(out))) {
      let j = i + 1, cls = false;
      while (j < src.length && src[j] !== "\n") {
        if (src[j] === "\\") { j += 2; continue; }
        if (src[j] === "[") cls = true; else if (src[j] === "]") cls = false; else if (src[j] === "/" && !cls) break;
        j++;
      }
      out += src.slice(i, j + 1); i = j + 1; prev = "/"; continue;
    }
    if (!/\s/.test(c)) prev = c;
    out += c; i++;
  }
  return out;
}

/** Every line of `src` (1-based) that names a vendor outside comments. */
export function vendorHits(src) {
  return stripComments(src).split("\n").flatMap((line, n) => (VENDOR.test(line) ? [{ line: n + 1, text: line.trim() }] : []));
}

function main(argv) {
  const files = argv.length ? argv : CORE_FILES.map((f) => `${root}${f}`);
  let bad = 0;
  for (const f of files) {
    for (const h of vendorHits(readFileSync(f, "utf8"))) {
      console.error(`${relative(process.cwd(), f)}:${h.line}: names a vendor outside a comment: ${h.text.slice(0, 160)}`);
      bad++;
    }
  }
  if (bad) {
    console.error("core code names no agent vendor (docs/design/byo-agents.md §9.8): put it in tools/adapters/<name>.json");
    return 1;
  }
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = main(process.argv.slice(2));
