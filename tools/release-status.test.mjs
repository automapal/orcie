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

// ---- Work board [automapal-orcie-lead]
import { branchesOf, buildGraph, collectWork, commitInfo, commitsNaming, dueAt, parseBoard, pullsFor, refsOf, resetWorkCache, stageOf, trackOf } from "./release-status.mjs";

const BOARD = `Pinned board.

| Who | Now | Next 1 | Next 2 |
|---|---|---|---|
| automapal-orcie-be | #562 bridge (on be/558-local 1e5fc7f) | #569 doc | — |
| automapal-orcie-be-3 | — | | |
| automapal-orcie-fe | #130 e2e (no push in 4h; due 01:55) | — | — |

_Team check 00:58 UTC_`;

test("parses the board table: one row per person, empty and dash cells dropped", () => {
  assert.deepEqual(parseBoard(BOARD), [
    { who: "automapal-orcie-be", now: "#562 bridge (on be/558-local 1e5fc7f)", next: ["#569 doc"] },
    { who: "automapal-orcie-be-3", now: "", next: [] },
    { who: "automapal-orcie-fe", now: "#130 e2e (no push in 4h; due 01:55)", next: [] },
  ]);
  assert.deepEqual(parseBoard("no table here"), []);
  assert.deepEqual(parseBoard(undefined), []);
});

test("refs and branches a cell names", () => {
  assert.deepEqual(refsOf("#558 slice 1, #569 and #558 again; not a/#12 or x#3"), [558, 569]);
  assert.deepEqual(branchesOf("on be/558-local, then fe/568-downloads-web."), ["be/558-local", "fe/568-downloads-web"]);
});

test("due times roll to the next day when earlier than the board edit", () => {
  assert.equal(dueAt("due 01:55", "2026-12-21T23:10:00Z"), "2026-12-22T01:55:00.000Z");
  assert.equal(dueAt("due 23:30", "2026-12-21T23:10:00Z"), "2026-12-21T23:30:00.000Z");
  assert.equal(dueAt("no due", "2026-12-21T23:10:00Z"), undefined);
});

test("on track, at risk and off track, with the reason", () => {
  const boardAt = "2026-12-22T00:58:00Z"; const now = Date.parse("2026-12-22T01:30:00Z");
  assert.deepEqual(trackOf({ now: "" }, { now, boardAt }), { state: "off", why: "nothing in Now" });
  assert.equal(trackOf({ now: "#130 e2e due 01:20" }, { now, boardAt }).state, "off");
  assert.deepEqual(trackOf({ now: "#130 e2e (no push in 4h; due 01:55)" }, { now, boardAt }), { state: "risk", why: "no push in 4h" });
  assert.deepEqual(trackOf({ now: "#568 e2e (flake parked)" }, { now, boardAt }), { state: "risk", why: "parked" });
  const old = { number: 577, state: "open", updatedAt: "2026-12-21T20:00:00Z" };
  assert.deepEqual(trackOf({ now: "#454 server" }, { now, boardAt, prs: [old] }), { state: "risk", why: "#577 has not moved for 5 h" });
  assert.deepEqual(trackOf({ now: "#454 server due 02:30" }, { now, boardAt, prs: [{ ...old, updatedAt: "2026-12-22T01:00:00Z" }] }), { state: "on", why: "due 02:30 UTC" });
});

test("pull requests belong to a cell by number, branch, or an issue their title names", () => {
  const pulls = [{ number: 574, branch: "be/558-local", title: "#558 local providers" }, { number: 579, branch: "be2/x", title: "#454 by model" }, { number: 9, branch: "y", title: "other" }];
  assert.deepEqual(pullsFor("#562 (on be/558-local)", pulls).map((p) => p.number), [574]);
  assert.deepEqual(pullsFor("#454 server", pulls).map((p) => p.number), [579]);
  assert.deepEqual(pullsFor("#9", pulls).map((p) => p.number), [9]);
});

test("main's commits that name an item, and its pipeline stage", () => {
  const log = [
    { sha: "aaa1111", subject: "[automapal-orcie-be] #562 server: bridge (#580)", body: "" },
    { sha: "bbb2222", subject: "web: downloads panel", body: "Closes #568" },
    { sha: "ccc3333", subject: "docs: mention #5620 and #56", body: "" },
  ];
  assert.deepEqual(commitsNaming(562, log), ["aaa1111"]);
  assert.deepEqual(commitsNaming(580, log), ["aaa1111"]);
  assert.deepEqual(commitsNaming(568, log), ["bbb2222"]);
  assert.deepEqual(commitsNaming(56, log), []);
  const releases = [{ version: "0.1.216", commits: [{ sha: "bbb2222abcd" }] }];
  const ctx = (shas) => ({ shas, releases, unreleased: [{ sha: "aaa1111" }], inRelease: () => false });
  assert.deepEqual(stageOf({ state: "open", pr: true }, ctx([])), { stage: "pr" });
  assert.deepEqual(stageOf({ state: "open" }, ctx([])), { stage: "issue" });
  assert.deepEqual(stageOf({ state: "closed" }, ctx(["aaa1111"])), { stage: "merged", sha: "aaa1111" });
  assert.deepEqual(stageOf({ state: "closed" }, ctx(["bbb2222"])), { stage: "released", version: "0.1.216", sha: "bbb2222" });
  assert.deepEqual(stageOf({ state: "closed" }, ctx([])), { stage: "closed" });
});

test("the work board: rows, item stages, PRs and open issues nobody has; no token says why", async () => {
  resetWorkCache();
  assert.match((await collectWork({ releases: [], unreleased: [] })).error, /GH_TOKEN/);
  const answers = {
    "/issues/232": { number: 232, body: BOARD, updated_at: "2026-12-22T00:58:00Z" },
    "/issues?state=open&per_page=100&sort=updated&page=1": [
      { number: 562, title: "[automapal-orcie-lead] OpenAI-only servers", state: "open", html_url: "u562", updated_at: "2026-12-22T00:00:00Z" },
      { number: 232, title: "board", state: "open", html_url: "u232" },
      { number: 300, title: "Nobody has me", state: "open", html_url: "u300", updated_at: "2026-12-20T00:00:00Z" },
      { number: 580, title: "[automapal-orcie-be] #562 server: bridge", state: "open", pull_request: {}, html_url: "u580" },
    ],
    "/pulls?state=open&per_page=100": [
      { number: 580, title: "[automapal-orcie-be] #562 server: bridge", state: "open", head: { ref: "be/562-bridge" }, html_url: "u580", updated_at: "2026-12-22T01:00:00Z" },
      { number: 24, title: "old research", state: "open", head: { ref: "research" }, html_url: "u24", updated_at: "2026-10-01T00:00:00Z" },
    ],
    "/issues/569": { number: 569, title: "bridge doc", state: "closed", html_url: "u569" },
    "/issues/130": { number: 130, title: "dm without model", state: "closed", html_url: "u130" },
  };
  const asked = [];
  const fetchImpl = async (url, opts) => {
    const path = url.replace("https://api.github.com/repos/automapal/orcie", ""); asked.push(path);
    assert.equal(opts.headers.authorization, "Bearer t");
    return path in answers ? { ok: true, json: async () => answers[path] } : { ok: false, status: 404, body: { cancel: async () => {} } };
  };
  const now = Date.parse("2026-12-22T01:30:00Z");
  const w = await collectWork({ token: "t", releases: [], unreleased: [], head: "", now, fetchImpl });
  assert.deepEqual(w.team.map((t) => [t.who, t.track.state]), [["automapal-orcie-be", "on"], ["automapal-orcie-be-3", "off"], ["automapal-orcie-fe", "risk"]]);
  assert.deepEqual(w.team[0].items.map((i) => [i.number, i.stage, i.via]), [[562, "pr", [580]]]);
  assert.deepEqual(w.team[0].nextItems.map((i) => [i.number, i.stage]), [[569, "closed"]]);
  assert.deepEqual(w.unowned.map((i) => i.number), [300]);
  assert.deepEqual(w.pulls.map((p) => [p.number, p.onBoard]), [[580, true], [24, false]]);
  assert.deepEqual(w.counts, { on: 1, risk: 1, off: 1 });
  assert.ok(w.graph.features.some((f) => f.id === "f:562" && f.title === "OpenAI-only servers"), "board issues are the map's features");
  assert.ok(w.graph.tasks.some((t) => t.id === "p:580" && t.features.includes("f:562")), "the board's PR is a task of its issue");
  const n = asked.length;
  await collectWork({ token: "t", releases: [], unreleased: [], head: "", now: now + 30_000, fetchImpl });
  assert.equal(asked.length, n, "asked at most once a minute");
  const page = html({ at: "2026-12-22T01:30:00Z", releases: [], unreleased: [], gate: { state: "ok" }, testServer: { url: "x" }, notes: [], next: "", work: { ...w, team: [{ ...w.team[0], now: "</script><b>x" }] } });
  assert.ok(!page.includes("</script><b>x"), "board text is escaped on the page");
  assert.match(text({ at: "x", releases: [], unreleased: [], gate: { state: "ok" }, testServer: { url: "x" }, notes: [], next: "", work: w }), /automapal-orcie-fe\s+AT RISK \(no push in 4h\)/);
});

test("feature map: a main commit's issues, agent and pull request", () => {
  assert.deepEqual(commitInfo({ subject: "[automapal-orcie-be-4] #568: downloads (#571)", body: "" }), { refs: [568], by: "automapal-orcie-be-4", pr: 571 });
  assert.deepEqual(commitInfo({ subject: "GAPS: tidy (#590)", body: "closes #12\n\nAgent: automapal-commander\n" }), { refs: [12], by: "automapal-commander", pr: 590 });
  assert.deepEqual(commitInfo({ subject: "plain", body: "" }), { refs: [], by: undefined, pr: undefined });
});

test("feature map: features from the board, tasks from open and merged PRs, commits, agents; many-to-many and ordered", () => {
  const rows = [{ who: "automapal-orcie-be", now: "#562 bridge (PR #580)", next: ["#455"] }, { who: "automapal-orcie-fe", now: "#568", next: [] }];
  const pulls = [{ number: 580, title: "#562 #558: bridge", url: "u580", by: "automapal-orcie-be" }, { number: 24, title: "old", url: "u24" }];
  const prCommits = new Map([[580, [{ sha: "a".repeat(40), message: "[automapal-orcie-be] first" }, { sha: "b".repeat(40), message: "second\n\nAgent: automapal-orcie-be-2" }]]]);
  const log = [
    { sha: "c".repeat(40), subject: "[automapal-orcie-fe] #568: panel (#578)", body: "" },
    { sha: "d".repeat(40), subject: "[automapal-orcie-be] #568: storage (#571)", body: "" },
    { sha: "e".repeat(40), subject: "[automapal-orcie-be] #999: unrelated (#9)", body: "" },
  ];
  const item = (n) => ({ number: n, title: `t${n}`, url: `u${n}`, stage: "issue", pr: n === 580 || n === 24 });
  const g = buildGraph({ rows, pulls, prCommits, log, item, hideReleased: false, stageOfSha: (sha) => (sha.startsWith("d") ? { stage: "released", version: "0.1.2" } : { stage: "merged" }) });
  assert.deepEqual(g.features.map((f) => f.id), ["f:568", "f:455", "f:558", "f:562"], "most-held-up first, then by number");
  const t = Object.fromEntries(g.tasks.map((x) => [x.id, x]));
  assert.deepEqual(t["p:580"].features.sort(), ["f:558", "f:562"], "one PR, two features");
  assert.deepEqual([t["p:578"].stage, t["p:571"].stage, t["p:571"].version], ["merged", "released", "0.1.2"]);
  assert.equal(t["plan:455:automapal-orcie-be"].stage, "issue", "a named issue with no PR is a planned task");
  assert.ok(!t["p:24"] && !t["p:9"], "PRs and commits outside the board's features stay off the map");
  assert.deepEqual(g.commits.filter((c) => c.tasks[0] === "p:580").map((c) => [c.label, c.agent]), [["bbbbbbbb", "a:automapal-orcie-be-2"], ["aaaaaaaa", "a:automapal-orcie-be"]], "newest first, the trailer names the agent");
  assert.deepEqual(g.agents.find((a) => a.id === "a:automapal-orcie-be"), { id: "a:automapal-orcie-be", label: "be", commits: 2 }, "an agent makes many commits");
  const idx = (id) => g.tasks.findIndex((x) => x.id === id);
  assert.ok(idx("p:578") < idx("plan:455:automapal-orcie-be") && idx("plan:455:automapal-orcie-be") < idx("p:580"), "tasks sit under their features");
  assert.equal(buildGraph({ rows, pulls, log, item, maxMerged: 1 }).tasks.filter((x) => x.features.includes("f:568") && x.stage !== "issue").length, 1, "newest merged PRs only");
  const page = html({ at: "x", releases: [], unreleased: [], gate: { state: "ok" }, testServer: { url: "x" }, notes: [], next: "", work: { team: [], unowned: [], pulls: [], counts: {}, graph: { ...g, features: [{ ...g.features[0], title: "</script><b>x" }] } } });
  assert.ok(!page.includes("</script><b>x"), "map text is escaped on the page");
});

test("feature map detail (#576): a click shows the gap, who is on it, and what blocks it, not a link away", () => {
  const now = Date.parse("2026-12-22T06:00:00Z");
  const rows = [{ who: "automapal-orcie-be", now: "#562 bridge (PR #580), waiting on commander", next: ["#455"] }, { who: "automapal-orcie-fe", now: "#568", next: [] }];
  const pulls = [{ number: 580, title: "#562: bridge", url: "u580", by: "automapal-orcie-be", updatedAt: "2026-12-21T20:00:00Z" }];
  const log = [{ sha: "c".repeat(40), subject: "[automapal-orcie-fe] #568: panel (#578)", body: "" }, { sha: "d".repeat(40), subject: "[automapal-orcie-be] #570: x (#571)", body: "" }];
  const item = (n) => ({ number: n, title: `t${n}`, url: `u${n}`, stage: n === 570 ? "released" : "issue", version: n === 570 ? "0.1.9" : undefined, open: n !== 570, pr: n === 580 });
  const rows2 = [...rows, { who: "automapal-orcie-be-2", now: "#570 follow-up", next: [] }];
  const g = buildGraph({ rows: rows2, pulls, log, item, now, hideReleased: false, stageOfSha: (sha) => (sha.startsWith("d") ? { stage: "released", version: "0.1.9" } : { stage: "merged" }) });
  const f = Object.fromEntries(g.features.map((x) => [x.id, x.detail]));
  assert.deepEqual(f["f:562"].gap, ["PR #580 is open: waiting for review and merge"]);
  assert.deepEqual(f["f:562"].people.map((p) => [p.who, p.slot]), [["be", "Now"]]);
  assert.match(f["f:562"].blockers.join("\n"), /be \(Now\): waiting on, “#562 bridge/);
  assert.match(f["f:562"].blockers.join("\n"), /PR #580 has not moved for 10 h/);
  assert.deepEqual(f["f:568"].gap, ["PR #578 is on main: waiting for the next release", "more planned by fe: no new pull request yet"]);
  assert.deepEqual(f["f:455"].gap, ["no pull request yet (planned by be)"]);
  assert.deepEqual(f["f:455"].people.map((p) => [p.who, p.slot]), [["be", "Next"]]);
  assert.deepEqual(f["f:455"].blockers, []);
  assert.match(f["f:570"].gap[0], /^done: the issue is closed \(released 0\.1\.9\)/);
  const t = Object.fromEntries(g.tasks.map((x) => [x.id, x.detail]));
  assert.deepEqual(t["p:580"].people.map((p) => p.who), ["be"]);
  assert.equal(t["p:580"].blockers.length, 2);
  assert.deepEqual(t["p:578"].people.map((p) => [p.who, p.slot]), [["fe", "author"]]);
  const page = html({ at: "x", releases: [], unreleased: [], gate: { state: "ok" }, testServer: { url: "x" }, notes: [], next: "", work: { team: [], unowned: [], pulls: [], counts: {}, graph: g } });
  assert.match(page, /role: "button"/, "boxes are buttons that open the panel");
  assert.ok(!/\$\(n\.url \? "a"/.test(page), "boxes no longer link away");
  assert.match(page, /Open on GitHub/, "the GitHub link moved into the panel");
});

test("feature map (#598): released features, tasks and commits leave the map; one still with an open PR stays", () => {
  const rows = [{ who: "automapal-orcie-be", now: "#570 follow-up", next: ["#571x #572"] }, { who: "automapal-orcie-fe", now: "#573", next: [] }];
  const pulls = [{ number: 580, title: "#573: more", url: "u580", by: "automapal-orcie-fe" }];
  const log = [{ sha: "d".repeat(40), subject: "[automapal-orcie-be] #570: x (#571)", body: "" }, { sha: "e".repeat(40), subject: "[automapal-orcie-be] #573: y (#574)", body: "" }, { sha: "c".repeat(40), subject: "[automapal-orcie-be] #572: z (#575)", body: "" }];
  const item = (n) => ({ number: n, title: `t${n}`, url: `u${n}`, stage: n === 570 || n === 573 ? "released" : "issue", open: n !== 570, pr: n === 580 });
  const g = buildGraph({ rows, pulls, log, item, stageOfSha: (sha) => (sha.startsWith("c") ? { stage: "merged" } : { stage: "released", version: "0.1.9" }) });
  assert.deepEqual(g.features.map((f) => f.id).sort(), ["f:572", "f:573"], "#570 is released and gone; #573 is released but has PR #580 open");
  assert.equal(g.releasedHidden, 1);
  assert.deepEqual(g.tasks.map((t) => t.id).sort(), ["p:575", "p:580", "plan:572:automapal-orcie-be"], "released PRs #571 and #574 are gone");
  assert.ok(g.commits.every((c) => c.stage !== "released"));
  assert.equal(buildGraph({ rows, pulls, log, item, hideReleased: false }).features.length, 3);
});

// [automapal-orcie-lead] owner #584: per-agent commit heatmap.
import { commitHeat } from "./release-status.mjs";
test("commitHeat buckets commits per agent by UTC day and hour, merges apart, board members with none shown quiet", () => {
  const now = Date.parse("2026-12-22T10:30:00Z");
  const log = [
    { sha: "a1", author: "automapal inc", committer: "automapal inc", at: "2026-12-22T09:10:00Z", subject: "[automapal-orcie-be-4] fix", body: "Agent: automapal-orcie-be-4" },
    { sha: "a2", author: "automapal inc", committer: "automapal-orcie-be-4", at: "2026-12-22T09:50:00+00:00", subject: "x", body: "Agent: automapal-orcie-be-4\n" },
    { sha: "a2", author: "automapal inc", committer: "automapal-orcie-be-4", at: "2026-12-22T09:50:00Z", subject: "x", body: "Agent: automapal-orcie-be-4" },
    { sha: "m1", author: "automapal inc", committer: "GitHub", at: "2026-12-21T23:05:00Z", subject: "[automapal-orcie-be-4] fix (#9)", body: "" },
    { sha: "f1", author: "automapal-orcie-fe", committer: "automapal-orcie-fe", at: "2026-12-16T00:00:00Z", subject: "no tag", body: "" },
    { sha: "old", author: "automapal inc", committer: "x", at: "2026-12-10T00:00:00Z", subject: "[automapal-orcie-fe] old", body: "" },
    { sha: "anon", author: "someone", committer: "someone", at: "2026-12-22T01:00:00Z", subject: "untagged", body: "" },
  ];
  const h = commitHeat(log, { now, team: ["automapal-orcie-be-4", "automapal-orcie-fe-3"] });
  assert.deepEqual(h.days, ["2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20", "2026-12-21", "2026-12-22"]);
  const be4 = h.agents.find((a) => a.who === "be-4");
  assert.equal(be4.grid[6][9], 2); assert.equal(be4.commits, 2); assert.equal(be4.commits24, 2);
  assert.equal(be4.merges[5][23], 1); assert.equal(be4.merged, 1); assert.equal(be4.merged24, 1);
  assert.equal(be4.last, "2026-12-22T09:50:00.000Z"); assert.equal(be4.quiet, false);
  const fe3 = h.agents.find((a) => a.who === "fe-3");
  assert.equal(fe3.commits, 0); assert.equal(fe3.quiet, true);
  const fe = h.agents.find((a) => a.who === "fe");
  assert.equal(fe.grid[0][0], 1); assert.equal(fe.commits, 1); assert.equal(fe.onBoard, false); assert.equal(fe.quiet, false);
  assert.equal(h.agents.length, 3); assert.equal(h.max, 2);
  assert.deepEqual(h.agents.map((a) => a.who), ["be-4", "fe", "fe-3"], "newest commit first, no commit last (owner #598)");
  const page = html({ at: new Date(now).toISOString(), heat: h, unreleased: [], releases: [], notes: [], gate: { state: "open" }, testServer: {} });
  assert.match(page, /function heatmap\(app\)/); assert.match(page, /"be-4"/);
  assert.match(text({ at: "x", heat: h, unreleased: [], releases: [], notes: [], gate: { state: "open" }, testServer: {} }), /fe-3 .* QUIET/);
});

// [automapal-orcie-lead] owner #621: "why are there no todo features in the dashboard, yet there are so many issues in github".
test("feature map (#621): an open issue whose earlier slices shipped stays as to-do; open issues off the board are features too", () => {
  const rows = [{ who: "automapal-orcie-be", now: "#229 slice 2", next: ["#194"] }];
  const log = [{ sha: "d".repeat(40), subject: "[automapal-orcie-be] #229: slice 1 (#600)", body: "" }, { sha: "e".repeat(40), subject: "[automapal-orcie-be] #194: walk (#613)", body: "" }];
  const item = (n) => ({ number: n, title: `t${n}`, url: `u${n}`, stage: n === 229 || n === 194 ? "released" : "issue", version: "0.1.9", open: n !== 194, pr: false });
  const g = buildGraph({ rows, pulls: [], log, item, todo: [300, 301], stageOfSha: () => ({ stage: "released", version: "0.1.9" }) });
  const f = Object.fromEntries(g.features.map((x) => [x.id, x]));
  assert.deepEqual(Object.keys(f).sort(), ["f:229", "f:300", "f:301"], "closed #194 is done; open #229 stays; #300 and #301 come from GitHub");
  assert.equal(g.releasedHidden, 1);
  assert.equal(f["f:229"].stage, "issue"); assert.equal(f["f:229"].shipped, "released"); assert.equal(f["f:229"].unowned, undefined);
  assert.equal(f["f:300"].unowned, true);
  assert.deepEqual(f["f:300"].detail.gap, ["nothing on the board works on it yet"]);
  assert.ok(g.tasks.some((t) => t.id === "plan:229:automapal-orcie-be"), "the board's slice-2 cell is a planned task");
});

test("feature map (#776): a number GitHub does not know is no feature; a pushed branch with no PR is a task with its commits", () => {
  const rows = [{ who: "automapal-orcie-be", now: "#568 local (LAN plan #2781)", next: ["#455 on be/455-x"] }];
  const item = (n) => ({ number: n, known: n !== 2781, title: `t${n}`, url: `u${n}`, stage: "issue", open: true, pr: false });
  const log = [{ sha: "f".repeat(40), subject: "[automapal-orcie-lead] #2781: link plan", body: "" }];
  const branches = [
    { name: "be/568-local", ahead: 4, commits: [{ sha: "1".repeat(40), subject: "[automapal-orcie-be] #568: storage", body: "" }] },
    { name: "be/455-x", ahead: 1, commits: [{ sha: "2".repeat(40), subject: "x", body: "Agent: automapal-orcie-be-2" }] },
    { name: "be/999-off-board", ahead: 1, commits: [{ sha: "3".repeat(40), subject: "y", body: "" }] },
  ];
  const g = buildGraph({ rows, pulls: [], log, item, branches });
  assert.deepEqual(g.features.map((f) => f.id).sort(), ["f:455", "f:568"], "#2781 (a room message) is not a feature");
  const t = Object.fromEntries(g.tasks.map((x) => [x.id, x]));
  assert.deepEqual([t["b:be/568-local"].stage, t["b:be/568-local"].who, t["b:be/568-local"].features], ["branch", "be", ["f:568"]]);
  assert.ok(t["b:be/455-x"], "a board cell naming the branch ties it too");
  assert.ok(!t["b:be/999-off-board"] && !t["plan:568:automapal-orcie-be"], "off-board branches stay off; a pushed branch replaces the planned box");
  assert.match(t["b:be/568-local"].detail.gap[0], /4 commits pushed, no pull request yet/);
  assert.deepEqual(g.commits.map((c) => [c.label, c.agent]).sort(), [["11111111", "a:automapal-orcie-be"], ["22222222", "a:automapal-orcie-be-2"]]);
});
