#!/usr/bin/env node
// C4 acceptance: one guest-turn call (model, system, max_tokens, messages; no tools) with the data folder's stored Claude credential.
// Prints the status, the stop reason and the first 200 characters of the answer, or the provider's error text as returned.
// Never prints the credential. Does not retry, switch credentials or change the request. Needs: npm run build -w @orcie/server
//   node tools/guest-call-check.mjs --data-dir <path> [--model claude-sonnet-5-5] [--workspace default]
const arg = (f, d) => { const i = process.argv.indexOf(f); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const dataDir = arg("--data-dir", undefined);
if (!dataDir) { console.error("needs --data-dir <path>"); process.exit(2); }
const { openFileCredentials } = await import("../packages/server/dist/adapters/file-credentials.js");
const { createGuestCall } = await import("../packages/server/dist/adapters/guest-call.js");
const credentials = openFileCredentials(dataDir, arg("--workspace", process.env.ORCIE_WORKSPACE ?? "default"));
const call = createGuestCall({ fetch, credential: () => credentials.get("provider", "claude") });
const r = await call({ agentId: "acceptance", model: arg("--model", "claude-sonnet-5-5"), system: "You are a test.", text: "Reply with the single word: ok" });
if (r.ok) { console.log(`HTTP 200 stop_reason=${r.stopReason} answer=${JSON.stringify(r.text.slice(0, 200))}`); process.exit(0); }
console.log(`REFUSED status=${r.status} error_type=${r.errorType ?? "none"} retry_after=${r.retryAfter ?? "none"} request_id=${r.requestId ?? "none"} error=${JSON.stringify(r.reason)}`); process.exit(1);
