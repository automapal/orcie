#!/usr/bin/env node
// C3 release gate (QA): runs restricted turns through the real `claude` CLI and fails unless it obeys. Needs a built agent
// package (npm run build -w @orcie/agent) and a signed-in claude (CLAUDE_CODE_OAUTH_TOKEN or a login). It sends four short prompts.
//   node tools/restricted-real-cli.mjs [--bin claude] [--model claude-sonnet-4-5]
import { createClaudeRunner } from "../packages/agent/dist/claude.js";
import { runRestrictedChecks } from "../packages/agent/dist/restricted-check.js";

const arg = (f, d) => { const i = process.argv.indexOf(f); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const bin = arg("--bin", "claude"), model = arg("--model", "claude-sonnet-4-5");
const results = await runRestrictedChecks(createClaudeRunner({ bin }), { model });
for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}: ${r.detail}`);
const bad = results.filter((r) => !r.ok).length;
console.log(bad === 0 ? `restricted-turn real-CLI check passed (${results.length} checks)` : `restricted-turn real-CLI check FAILED (${bad} of ${results.length})`);
process.exit(bad === 0 ? 0 : 1);
