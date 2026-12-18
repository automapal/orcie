// Tests for tools/release-status.mjs (node --test tools/release-status.test.mjs). [automapal-orcie-lead]
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { builtFrom, holdMarker, hookPaths, html } from "./release-status.mjs";

test("reads the hook-gate paths from the real release-brew.sh", () => {
  const paths = hookPaths(readFileSync(new URL("../scripts/release-brew.sh", import.meta.url), "utf8"));
  assert.ok(paths.includes("packages/agent"), "packages/agent is a hook path");
  assert.ok(paths.includes("packages/server/src/domain/conversation-router.ts"));
  assert.ok(paths.includes(":(glob)packages/server/src/**/*vault*"), "the glob keeps its quotes stripped");
  assert.ok(paths.every((p) => !p.includes('"') && !p.endsWith(")")), `clean pathspecs: ${paths.join(" ")}`);
});

test("hold marker: the newest 'do not release' / 'release ok' line decides, mid-sentence mentions don't count", () => {
  assert.equal(holdMarker("fix x\n\ndo not release: waits for #12\n"), "do not release: waits for #12");
  assert.equal(holdMarker("release ok\n\ndo not release yet"), undefined); // newest first, as git log prints
  assert.equal(holdMarker("we said do not release earlier"), undefined);
});

test("built-from parsing", () => {
  assert.equal(builtFrom("Built from automapal/orcie f00bfe4."), "f00bfe4");
  assert.equal(builtFrom("no source"), undefined);
});

test("the page escapes commit text", () => {
  const page = html({ at: "now", releases: [], unreleased: [{ sha: "abc1234", when: "1m", author: "x", subject: "<script>alert(1)</script>" }], gate: { state: "ok" }, testServer: { url: "u", unreachable: true }, next: "n", notes: [] });
  assert.ok(!page.includes("<script>alert"), "subject is escaped");
  assert.ok(page.includes("&lt;script&gt;"));
});
