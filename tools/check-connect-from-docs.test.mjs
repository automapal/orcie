// Tests for the docs-alone connect check (GOAL #1631 gap 14). [automapal-orcie-frontend]
// The real page passes; a page with a step removed, or a step that is wrong, fails.
// The run tests need a built server (npm run build), as local CI has by then.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { checkConnect, connectSteps, listGaps, PAGE, stepCommands } from "./check-connect-from-docs.mjs";

const md = readFileSync(fileURLToPath(new URL(`../${PAGE}`, import.meta.url)), "utf8");
const dropStep = (page, re) => page.split("\n").filter((l) => !re.test(l)).join("\n");

test("the page's list has the steps a client needs, each with its command", () => {
  const steps = connectSteps(md);
  assert.ok(steps.length >= 8);
  assert.deepEqual(listGaps(steps), []);
  assert.deepEqual(stepCommands("Claim one: `C=c_ops; CL=$(x -X POST ...)`, then `ID=$(echo x)`. If `ID` is `null`"), ["C=c_ops; CL=$(x -X POST ...)", "ID=$(echo x)"]);
});

test("a list without the progress step fails before anything runs", () => {
  const gaps = listGaps(connectSteps(dropStep(md, /\/x\/v1\/progress/)));
  assert.deepEqual(gaps, ['the "Connect yourself" steps never call /x/v1/progress']);
});

test("a page without the section fails", () => {
  assert.equal(listGaps(connectSteps(md.replace("## Connect yourself", "## Connect"))).length, 1);
});

test("the real page connects", async () => {
  assert.deepEqual(await checkConnect(md), []);
});

test("a reply step with a wrong key fails", async () => {
  const wrong = md.replace("{conversationId:$c,claimId:$id,text:$t}", "{conversationId:$c,claimToken:$id,text:$t}");
  assert.notEqual(wrong, md);
  const gaps = await checkConnect(wrong);
  assert.ok(gaps.some((g) => /^step 8: the server refused it/.test(g)), gaps.join("\n"));
  assert.ok(gaps.some((g) => /owner sees no reply/.test(g)), gaps.join("\n"));
});

test("a progress step with a wrong route fails", async () => {
  const wrong = md.replace('x -X POST "$ORCIE_URL/x/v1/progress"', 'x -X POST "$ORCIE_URL/x/v1/steps"');
  assert.notEqual(wrong, md);
  const gaps = await checkConnect(wrong);
  assert.ok(gaps.some((g) => /never call \/x\/v1\/progress/.test(g)), gaps.join("\n"));
});

test("a claim step that reads the wrong field fails", async () => {
  const wrong = md.replace("jq -r .claimId)", "jq -r .id)");
  assert.notEqual(wrong, md);
  const gaps = await checkConnect(wrong);
  assert.ok(gaps.some((g) => /left no claim id/.test(g)), gaps.join("\n"));
});
