import { mkdtempSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { GIT_HELPER_ENV } from "../src/claude.js";
import { execEnv, runExec } from "../src/exec.js";

const ws = mkdtempSync(join(tmpdir(), "exec-"));
afterAll(() => rmSync(ws, { recursive: true, force: true })); // lead #428 [automapal-orcie-be-4]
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
  it("passes the turn's hook port and token, for git's credential helper (D66)", () => {
    const tok = "abcdefghijklmnop1234";
    expect(execEnv({ AGENT_PORT: "4711", ORCIE_HOOK_TOKEN: tok, OPENAI_API_KEY: "k" }, "/w")).toMatchObject({ AGENT_PORT: "4711", ORCIE_HOOK_TOKEN: tok, ...GIT_HELPER_ENV });
    // D66: a service environment can't add a helper to git's list or replace it.
    expect(execEnv({ AGENT_PORT: "4711", ORCIE_HOOK_TOKEN: tok, GIT_CONFIG_COUNT: "3", GIT_CONFIG_KEY_2: "credential.helper", GIT_CONFIG_VALUE_2: "store" }, "/w")).not.toHaveProperty("GIT_CONFIG_KEY_2");
    expect(execEnv({ AGENT_PORT: "4711", ORCIE_HOOK_TOKEN: tok }, "/w")).not.toHaveProperty("OPENAI_API_KEY");
    expect(execEnv({ AGENT_PORT: "47x", ORCIE_HOOK_TOKEN: tok }, "/w")).not.toHaveProperty("ORCIE_HOOK_TOKEN");
    expect(execEnv({ AGENT_PORT: "47x", ORCIE_HOOK_TOKEN: tok }, "/w")).not.toHaveProperty("GIT_CONFIG_COUNT");
    expect(execEnv({ AGENT_PORT: "4711", ORCIE_HOOK_TOKEN: "short" }, "/w")).not.toHaveProperty("AGENT_PORT");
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
  it("a stop signal is not reported as a timeout (QA on fc9dd16)", async () => {
    const { spawn } = await import("node:child_process");
    const p = spawn(REAPER!, ["30", "sleep 30"], { stdio: "ignore" });
    await new Promise((res) => setTimeout(res, 300));
    const code = await new Promise((res) => { p.on("exit", (c) => res(c)); p.kill("SIGTERM"); });
    expect(code).toBe(143);
  });
  it("sweeps a fork loop", async () => {
    const r = await runR("(while :; do setsid sleep 7777 & done) >/dev/null 2>&1 & sleep 0.3; echo forkloop", 3);
    expect(r.text).toContain("forkloop");
    const { execSync } = await import("node:child_process");
    await new Promise((res) => setTimeout(res, 500));
    expect(execSync("pgrep -f 'sleep 777[7]' || true").toString().trim()).toBe("");
  });
  it("--wrap: if a per-call reaper is SIGKILLed mid-call, the wrapper around the MCP server still kills its setsid child", async () => {
    const { spawn } = await import("node:child_process");
    const { readFileSync, writeFileSync } = await import("node:fs");
    const esc = join(ws, "wrap-esc"), pidf = join(ws, "helper.pid"), mcp = join(ws, "mcp.sh");
    writeFileSync(mcp, `${REAPER} 30 'setsid sh -c "sleep 2; touch ${esc}"; sleep 30' &\necho $! > ${pidf}\nsleep 30\n`);
    const w = spawn(REAPER!, ["--wrap", "sh", mcp], { stdio: "ignore" });
    await new Promise((res) => setTimeout(res, 700));
    process.kill(Number(readFileSync(pidf, "utf8").trim()), "SIGKILL");
    await new Promise((res) => setTimeout(res, 3000));
    expect(existsSync(esc)).toBe(false);
    const code = await new Promise((res) => { w.on("exit", (c) => res(c)); w.kill("SIGTERM"); });
    expect(code).toBe(143);
  });
  it("--wrap: when the wrapped program exits, what it left behind is swept and its status kept", async () => {
    const { spawnSync } = await import("node:child_process");
    const esc = join(ws, "wrap-esc2");
    // A time limit: spawnSync blocks the event loop, so without one a hung reaper held the CI job to its 20-minute cap
    // (run 47470439786). A hang now fails here, with status null.
    const r = spawnSync(REAPER!, ["--wrap", "sh", "-c", `setsid sh -c "sleep 1; touch ${esc}" & exit 7`], { timeout: 15_000 });
    expect(r.status).toBe(7);
    await new Promise((res) => setTimeout(res, 1500));
    expect(existsSync(esc)).toBe(false);
  });
});
