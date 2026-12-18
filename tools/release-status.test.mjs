// Tests for tools/release-status.mjs (node --test tools/release-status.test.mjs). [automapal-orcie-lead]
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { builtFrom, releaseList, holdMarker, hookPaths, html, nextSlot, parseVersion, planFor, tailLines, text, typicalMinutes } from "./release-status.mjs";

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
  assert.ok(page.includes("\\u003cscript>alert"), "embedded as JSON with < escaped; the page renders it as text");
});

test("reads the test server's version from `orcie version` output", () => {
  assert.deepEqual(parseVersion("orcie 0.1.142 (built from f00bfe4)\n"), { version: "0.1.142", from: "f00bfe4" });
  assert.deepEqual(parseVersion("orcie 0.1.142\n"), { version: "0.1.142" });
  assert.equal(parseVersion("sudo: orcie: command not found"), undefined);
});

test("the autorelease log tail is shown, last lines only, escaped on the page", () => {
  assert.deepEqual(tailLines("a\n\nb\nc\n", 2), ["b", "c"]);
  const s = { at: "now", releases: [], unreleased: [], gate: { state: "ok" }, testServer: { url: "ssh t", version: "0.1.142" }, next: "n", notes: [], autorelease: { path: "/l", at: "2026-12-18T07:40:00Z", lines: ["Held: <x>"] } };
  assert.ok(html(s).includes("Held: \\u003cx>"));
  assert.match(text(s), /Autorelease log \/l .*\n  Held: <x>/);
});

test("schedule: the next autorelease run is the next :01, :11, :21 …", () => {
  const at = (t) => new Date(nextSlot(Date.parse(t))).toISOString();
  assert.equal(at("2026-12-18T07:01:00.000Z"), "2026-12-18T07:01:00.000Z");
  assert.equal(at("2026-12-18T07:01:01.000Z"), "2026-12-18T07:11:00.000Z");
  assert.equal(at("2026-12-18T07:55:00.000Z"), "2026-12-18T08:01:00.000Z");
});

test("typical release time: median of published minus the run after the newest commit, 18 without history", () => {
  const rel = (at, committedAt) => ({ at, commits: [{ committedAt }] });
  assert.equal(typicalMinutes([]), 18);
  // runs at 07:01, 07:11, 07:21: 14, 16 and 30 minutes -> 16
  assert.equal(typicalMinutes([rel("2026-12-18T07:15:00Z", "2026-12-18T06:58:00Z"), rel("2026-12-18T07:27:00Z", "2026-12-18T07:05:00Z"), rel("2026-12-18T07:51:00Z", "2026-12-18T07:20:00Z")]), 16);
});

test("a waiting commit's plan: waiting, then building, then overdue; held stops it; a running release takes earlier commits", () => {
  const now = (t) => Date.parse(t);
  const c = "2026-12-18T07:03:00Z"; // next run 07:11, typical 15 -> expected 07:26
  assert.deepEqual(planFor(c, { now: now("2026-12-18T07:05:00Z"), typicalMin: 15 }), { stage: "waiting", startAt: "2026-12-18T07:11:00.000Z", etaAt: "2026-12-18T07:26:00.000Z" });
  assert.equal(planFor(c, { now: now("2026-12-18T07:20:00Z"), typicalMin: 15 }).stage, "building");
  assert.equal(planFor(c, { now: now("2026-12-18T07:40:00Z"), typicalMin: 15 }).stage, "overdue");
  assert.deepEqual(planFor(c, { now: now("2026-12-18T07:05:00Z"), typicalMin: 15, held: true }), { stage: "held" });
  const running = { since: "2026-12-18T07:01:00Z" };
  assert.equal(planFor("2026-12-18T07:00:00Z", { now: now("2026-12-18T07:05:00Z"), typicalMin: 15, running }).etaAt, "2026-12-18T07:16:00.000Z");
  assert.equal(planFor(c, { now: now("2026-12-18T07:05:00Z"), typicalMin: 15, running }).startAt, "2026-12-18T07:21:00.000Z"); // after 07:16
});

test("the releases list is asked with its ETag, a 304 reuses it, and an error falls back to the last good list", async () => {
  const calls = [];
  const res = (status, body, etag) => ({ status, ok: status === 200, headers: { get: (h) => (h === "etag" ? etag : null) }, json: async () => body });
  const answers = [res(200, [{ tag_name: "v1" }], '"e1"'), res(304), res(403)];
  const f = async (_u, o) => { calls.push(o.headers["if-none-match"]); return answers.shift(); };
  assert.equal((await releaseList(undefined, f))[0].tag_name, "v1");
  assert.equal((await releaseList(undefined, f))[0].tag_name, "v1");
  assert.equal((await releaseList(undefined, f))[0].tag_name, "v1");
  assert.deepEqual(calls, [undefined, '"e1"', '"e1"']);
});

test("GitHub token: env first, else gh auth token, else none", async () => {
  const { githubToken } = await import("./release-status.mjs?fresh=1");
  assert.equal(githubToken({ GH_TOKEN: "a" }, () => "b"), "a");
  assert.equal(githubToken({}, () => "b\n"), "b");
  assert.equal(githubToken({}, () => "c"), "b", "gh is asked once");
  const { githubToken: none } = await import("./release-status.mjs?fresh=2");
  assert.equal(none({}, () => { throw new Error("gh not signed in"); }), undefined);
});
