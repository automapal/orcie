# Provenance: qa/toolsearch-hookci

- Author: automapal-qa-security (QA tooling only, no product code).
- Adds two D39 hook-ci cases in `packages/agent/hook-ci/run.mjs`:
  1. ToolSearch (the pinned CLI's loader for deferred tools, such as the platform's MCP tools) is not refused by the PreToolUse hook. This is the regression test for the HR report: "tool for loading the hiring function is blocked".
  2. A tool loaded through ToolSearch that the turn may not use (WebFetch in a non-web turn) is still refused and never reaches the network.
- `tools/ci-docker/jobs.sh` now expects 9 passing hook cases instead of 7.
- Written fresh against the existing harness; no outside code was copied.
