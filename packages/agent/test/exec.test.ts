import { mkdtempSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { execEnv, runExec } from "../src/exec.js";

const ws = mkdtempSync(join(tmpdir(), "exec-"));
const run = (command: string, extra: Record<string, unknown> = {}, maxOut?: number) => runExec({ command, ...extra }, { cwd: ws, env: execEnv({ PATH: process.env["PATH"], CLAUDE_CODE_OAUTH_TOKEN: "secret", OPENAI_API_KEY: "secret" }, ws), ...(maxOut ? { maxOut } : {}) });

describe("exec, the one-shot command tool (row P, ruling (c))", () => {
  it("runs in the workspace and reports the exit code", async () => {
    const r = await run("pwd; exit 3");
    expect(r.text).toContain(ws.replace(/^\/private/, "").split("/").pop());
    expect(r.text).toContain("[exit 3]");
    expect(r.isError).toBe(true);
  });
  it("never passes the provider token or keys to the command", async () => {
    const r = await run("env");
    expect(r.text).not.toContain("secret");
    expect(Object.keys(execEnv({ A: "1", OPENAI_API_KEY: "k" }, "/w")).sort()).toEqual(["HOME", "LANG", "PATH", "TERM"]);
  });
  it("closes stdin, so nothing can wait for input", async () => {
    const r = await run("cat; echo after", { timeoutSec: 5 });
    expect(r.text).toContain("after");
    expect(r.text).toContain("[exit 0]");
  });
  it("stops background children in its process group at the end", async () => {
    const marker = join(ws, "bg-still-running");
    await run(`(sleep 1; touch ${marker}) & echo started`);
    await new Promise((r) => setTimeout(r, 1800));
    expect(existsSync(marker)).toBe(false);
  });
  it("stops a command at its timeout", async () => {
    const t0 = Date.now();
    const r = await run("sleep 30", { timeoutSec: 1 });
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(r.text).toContain("[stopped after 1 s]");
    expect(r.isError).toBe(true);
  });
  it("caps the output", async () => {
    const r = await run("yes x | head -c 100000", {}, 1000);
    expect(r.text).toContain("[output cut at 1000 bytes]");
    expect(r.text.length).toBeLessThan(1100);
  });
  it("refuses bad arguments without running anything", async () => {
    for (const a of [{}, { command: "" }, { command: "a\u0000b" }, { command: "true", timeoutSec: 0 }, { command: "true", timeoutSec: 601 }, { command: 5 }]) {
      expect((await runExec(a, { cwd: ws })).isError, JSON.stringify(a)).toBe(true);
    }
  });
});

// Linux only, with the compiled helper (codex-gate builds it and sets EXEC_REAPER): nothing the command starts outlives the
// call, setsid and double forks included (QA and lead on aaca743).
const REAPER = process.env["EXEC_REAPER"];
describe.skipIf(!REAPER)("exec under exec-reaper", () => {
  const runR = (command: string, timeoutSec = 10) => runExec({ command, timeoutSec }, { cwd: ws, env: execEnv(process.env, ws), reaper: REAPER! });
  it("kills setsid and double-forked children, not just the process group", async () => {
    const m = (n: string) => join(ws, n);
    const r = await runR(`(sleep 1; touch ${m("plain")}) & setsid sh -c "sleep 1; touch ${m("setsid")}" & sh -c "sh -c 'sleep 1; touch ${m("dfork")}' & exit"; echo started`);
    expect(r.text).toContain("started");
    await new Promise((res) => setTimeout(res, 2000));
    for (const n of ["plain", "setsid", "dfork"]) expect(existsSync(m(n)), n).toBe(false);
  });
  it("reports the exit code and a timeout", async () => {
    expect((await runR("echo hi; exit 3")).text).toMatch(/hi[\s\S]*\[exit 3\]/);
    const t = await runR("setsid sleep 30", 1);
    expect(t.text).toContain("[stopped after 1 s]");
  });
  it("sweeps a fork loop", async () => {
    const r = await runR("(while :; do setsid sleep 7777 & done) >/dev/null 2>&1 & sleep 0.3; echo forkloop", 3);
    expect(r.text).toContain("forkloop");
    const { execSync } = await import("node:child_process");
    await new Promise((res) => setTimeout(res, 500));
    expect(execSync("pgrep -f 'sleep 777[7]' || true").toString().trim()).toBe("");
  });
});
