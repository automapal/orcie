import { chmodSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createClaudeRunner } from "../src/claude.js";

// C3 (QA): a restricted turn runs in a fresh empty folder; it must be removed however the turn ends.
// Flaky when found (a parallel file's restricted turn made a folder in the shared temp folder): every test here runs with its own TMPDIR,
// which os.tmpdir() reads at call time, so only this file's turns can leave a folder where `dirs()` looks.
const realTmp = tmpdir(); const savedTmp = process.env["TMPDIR"]; let ownTmp = "";
beforeEach(() => { ownTmp = mkdtempSync(join(realTmp, "orcie-cleanup-test-")); process.env["TMPDIR"] = ownTmp; });
const dirs = () => readdirSync(tmpdir()).filter((n) => n.startsWith("orcie-restricted-"));
const made: string[] = [];
afterEach(() => { for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true }); if (savedTmp === undefined) delete process.env["TMPDIR"]; else process.env["TMPDIR"] = savedTmp; rmSync(ownTmp, { recursive: true, force: true }); });
const fakeBin = (script: string) => { const d = mkdtempSync(join(tmpdir(), "fake-claude-")); made.push(d); const p = join(d, "claude"); writeFileSync(p, `#!/bin/sh\n${script}\n`); chmodSync(p, 0o755); return p; };
const drain = async (it: AsyncIterable<unknown>) => { const out: unknown[] = []; try { for await (const l of it) out.push(l); } catch (e) { out.push({ threw: String(e) }); } return out; };
const input = { prompt: "hi", model: "claude-sonnet-4-5", restricted: true as const };
const settle = () => new Promise((r) => setTimeout(r, 300));

describe("the restricted turn's folder is removed however the turn ends", () => {
  it("when the CLI exits non-zero straight away (not signed in)", async () => {
    const before = dirs();
    const lines = await drain(createClaudeRunner({ bin: fakeBin("echo 'Not logged in' >&2; exit 1") })(input, new AbortController().signal));
    await settle();
    expect(JSON.stringify(lines)).toContain("claude exited with code 1");
    expect(dirs().filter((d) => !before.includes(d))).toEqual([]);
  });
  it("when the program can't be started at all (missing --bin)", async () => {
    const before = dirs();
    const lines = await drain(createClaudeRunner({ bin: "/nonexistent/claude-bin" })(input, new AbortController().signal));
    await settle();
    expect(lines.length).toBeGreaterThan(0); // an error line or a thrown error, never a silent success
    expect(dirs().filter((d) => !before.includes(d))).toEqual([]);
  });
  it("when the turn is aborted mid-stream", async () => {
    const before = dirs();
    const ac = new AbortController();
    const run = createClaudeRunner({ bin: fakeBin(`echo '{"type":"system","subtype":"init","session_id":"s","tools":[]}'; echo '{"type":"assistant","message":{"content":[{"type":"text","text":"hi"}]}}'; exec sleep 30`) })(input, ac.signal);
    const it = run[Symbol.asyncIterator]();
    await it.next();
    ac.abort();
    await drain({ [Symbol.asyncIterator]: () => it });
    await settle();
    expect(dirs().filter((d) => !before.includes(d))).toEqual([]);
  });
  it("when the CLI finishes normally", async () => {
    const before = dirs();
    await drain(createClaudeRunner({ bin: fakeBin(`echo '{"type":"system","subtype":"init","session_id":"s","tools":[]}'; echo '{"type":"result","subtype":"success","result":"ok","session_id":"s"}'`) })(input, new AbortController().signal));
    await settle();
    expect(dirs().filter((d) => !before.includes(d))).toEqual([]);
  });
});
