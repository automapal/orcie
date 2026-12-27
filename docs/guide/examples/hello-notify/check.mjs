// Checks a plugin package with the same code Orcie runs at install: node check.mjs hello-1.0.0.orcieplugin [automapal-orcie-be]
import { readFileSync } from "node:fs";
import { checkPackage } from "@orcie/plugin-sdk";

const file = process.argv[2];
if (!file) { console.error("usage: node check.mjs <package.orcieplugin>"); process.exit(2); }
const r = checkPackage(readFileSync(file));
if (r.ok) console.log(`ok: ${r.manifest.id} ${r.manifest.version}, ${r.files.length} files, badge ${r.badge}`);
else { console.error(`refused: ${r.code} ${r.detail ?? ""}`); for (const p of r.problems ?? []) console.error(`  ${p.path}: ${p.message}`); process.exit(1); }
