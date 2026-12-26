// Tests for tools/test-tmp-guard.mjs (node --test tools/test-tmp-guard.test.mjs), lead #428. [automapal-orcie-be-4]
import { test } from "node:test";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { baseTmp, closeGuard, guardMode, guardRegistry, leftoverMessage, leftovers, openGuard } from "./test-tmp-guard.mjs";

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), "tg-test-"));
  return { dir, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test("openGuard points TMPDIR at a fresh folder under the base, closeGuard restores it and removes the folder", () => {
  const s = scratch();
  try {
    const env = { TMPDIR: "/somewhere", ORCIE_TEST_TMP_BASE: s.dir };
    const g = openGuard(env);
    assert.equal(env.TMPDIR, g.dir);
    assert.ok(g.dir.startsWith(join(s.dir, "tg-")), g.dir);
    assert.ok(existsSync(g.dir));
    writeFileSync(join(g.dir, "plain.txt"), "x");
    assert.deepEqual(closeGuard(g, env), []);
    assert.equal(env.TMPDIR, "/somewhere");
    assert.equal(existsSync(g.dir), false);
  } finally {
    s.done();
  }
});

test("closeGuard names the orcie-* folders a file left (and only those), and removes them with the folder", () => {
  const s = scratch();
  try {
    const env = { ORCIE_TEST_TMP_BASE: s.dir };
    const g = openGuard(env);
    mkdirSync(join(g.dir, "orcie-key-abc"));
    writeFileSync(join(g.dir, "orcie-key-abc", "k"), "secret");
    mkdirSync(join(g.dir, "orcie-entry-xyz"));
    mkdirSync(join(g.dir, "other-thing"));
    assert.deepEqual(closeGuard(g, env), ["orcie-entry-xyz", "orcie-key-abc"]);
    assert.equal("TMPDIR" in env, false, "TMPDIR unset again when it was unset before");
    assert.equal(existsSync(g.dir), false);
  } finally {
    s.done();
  }
});

test("baseTmp is kept once, so a second guard is not made inside the first", () => {
  const s = scratch();
  try {
    const env = { TMPDIR: s.dir };
    const base = baseTmp(env);
    const g1 = openGuard(env);
    const g2 = openGuard(env);
    assert.equal(baseTmp(env), base);
    assert.ok(g2.dir.startsWith(join(s.dir, "tg-")), g2.dir);
    closeGuard(g2, env);
    closeGuard(g1, env);
    assert.equal(env.TMPDIR, s.dir);
  } finally {
    s.done();
  }
});

test("leftovers of a missing folder is empty; the message names the file and the folders", () => {
  assert.deepEqual(leftovers(join(tmpdir(), "tg-missing-" + process.pid)), []);
  assert.equal(leftoverMessage("a.test.ts", []), "");
  const msg = leftoverMessage("test/a.test.ts", ["orcie-a-1", "orcie-b-2"]);
  assert.match(msg, /test\/a\.test\.ts left 2 orcie-\* temp folder\(s\): orcie-a-1, orcie-b-2/);
  const many = leftoverMessage("f", Array.from({ length: 12 }, (_, i) => `orcie-${i}`));
  assert.match(many, /\(12 in all\)/);
});

test("guardMode: warn by default, strict and off when asked", () => {
  assert.equal(guardMode({}), "warn");
  assert.equal(guardMode({ ORCIE_TMP_GUARD: "strict" }), "strict");
  assert.equal(guardMode({ ORCIE_TMP_GUARD: "off" }), "off");
  assert.equal(guardMode({ ORCIE_TMP_GUARD: "bogus" }), "warn");
});

// lead #430: a file with every test skipped runs no afterAll, so its guard folder stayed in the temp dir.
test("guardRegistry: a guard left open is closed by the next open and by the process's exit", () => {
  const s = scratch();
  try {
    const env = { ORCIE_TEST_TMP_BASE: s.dir }, store = {}, proc = new EventEmitter();
    const reg = guardRegistry(store, proc);
    const skipped = reg.open(env);
    const next = reg.open(env);
    assert.equal(existsSync(skipped.dir), false, "the skipped file's folder went when the next file opened");
    assert.equal(reg.size, 1);
    assert.deepEqual(guardRegistry(store, proc).close(next), [], "a second registry on the same store shares the list");
    assert.equal(existsSync(next.dir), false);
    assert.deepEqual(reg.close(next), [], "closing twice is a no-op");
    const last = reg.open(env);
    assert.equal(proc.listenerCount("exit"), 1, "one exit listener per process, however many files");
    proc.emit("exit");
    assert.equal(existsSync(last.dir), false);
    assert.equal("TMPDIR" in env, false, "TMPDIR restored in the env the guard was opened in");
  } finally {
    s.done();
  }
});

test("guardRegistry: SIGTERM (how vitest ends a forks worker) removes the open folder and still ends the process", async () => {
  const s = scratch();
  try {
    const mod = fileURLToPath(new URL("./test-tmp-guard.mjs", import.meta.url));
    const code = `const { guardRegistry } = await import(${JSON.stringify(mod)});
      const g = guardRegistry().open(); process.stdout.write(g.dir + "\\n"); setInterval(() => {}, 1000);`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", code], {
      env: { ...process.env, ORCIE_TEST_TMP_BASE: s.dir }, stdio: ["ignore", "pipe", "inherit"],
    });
    const dir = await new Promise((resolve) => child.stdout.once("data", (b) => resolve(String(b).trim())));
    assert.ok(existsSync(dir), dir);
    const ended = new Promise((resolve) => child.once("exit", (codeOut, signal) => resolve(signal)));
    child.kill("SIGTERM");
    assert.equal(await ended, "SIGTERM");
    assert.equal(existsSync(dir), false);
  } finally {
    s.done();
  }
});
