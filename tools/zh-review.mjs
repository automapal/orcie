#!/usr/bin/env node
// D140: every Simplified Chinese string of the web app next to its English, for a native speaker's review.
// Writes a CSV (key, English, Chinese, note) that opens in a spreadsheet; the reviewer adds a fourth column.
// Usage: node tools/zh-review.mjs [out.csv]   (default: zh-CN-review.csv in the current folder)
// Author: automapal-frontend-dev.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (f) => JSON.parse(readFileSync(join(root, "apps/web/src/i18n", f), "utf8"));
const en = read("en.json");
const zh = read("zh-CN.json");

/** One row per string; a plural becomes one row per form (key#one, key#other). */
function rows() {
  const out = [];
  for (const key of Object.keys(en).sort()) {
    const e = en[key];
    const z = Object.prototype.hasOwnProperty.call(zh, key) ? zh[key] : undefined;
    if (e && typeof e === "object") {
      const forms = new Set([...Object.keys(e), ...(z && typeof z === "object" ? Object.keys(z) : [])]);
      for (const f of forms) {
        const zf = z && typeof z === "object" ? (z[f] ?? z.other) : undefined;
        out.push([`${key}#${f}`, e[f] ?? e.other ?? "", zf ?? "", zf === undefined ? "missing: shows English" : ""]);
      }
    } else {
      out.push([key, e, typeof z === "string" ? z : "", z === undefined ? "missing: shows English" : ""]);
    }
  }
  return out;
}

const cell = (v) => `"${String(v).replace(/"/g, '""')}"`;
const lines = [["key", "English", "简体中文", "note"], ...rows()].map((r) => r.map(cell).join(","));
const out = process.argv[2] ?? "zh-CN-review.csv";
// A byte-order mark so spreadsheet apps read the file as UTF-8 (the Chinese would show garbled without it).
writeFileSync(out, `\ufeff${lines.join("\r\n")}\r\n`, "utf8");
const missing = lines.filter((l) => l.endsWith('"missing: shows English"')).length;
console.log(`${lines.length - 1} strings written to ${out}; ${missing} have no Chinese yet.`);
