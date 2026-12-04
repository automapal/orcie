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
  it("stops the whole process group at the end, background children included", async () => {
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
