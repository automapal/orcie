import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { offeredTools, startResponsesMock, toolOutputs, type MockResponses } from "./responses-mock.js";

let mock: MockResponses | undefined; let dir = "";
afterEach(async () => { await mock?.stop(); mock = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); dir = ""; });

describe("Responses mock (P1 harness)", () => {
  it("answers scripted steps in order as SSE, fills $SESSION, and logs every request", async () => {
    mock = await startResponsesMock([{ call: { name: "write_stdin", args: { session_id: "$SESSION", chars: "x" } } }, { text: "done" }]);
    const post = (body: unknown) => fetch(`${mock!.url}/responses`, { method: "POST", body: JSON.stringify(body) }).then((r) => r.text());
    const first = await post({ tools: [{ type: "function", name: "exec_command" }, { type: "web_search" }] });
    expect(first).toContain('"name":"write_stdin"');
    expect(first).toContain('\\"session_id\\":0');
    const second = await post({ input: [{ type: "function_call_output", call_id: "call_1", output: "Process running with session ID 4242" }] });
    expect(second).toContain('"output_text","text":"done"');
    expect(offeredTools(mock.requests[0]!.body)).toEqual(["exec_command", "web_search"]);
    expect(toolOutputs(mock.requests[1]!.body)).toEqual([{ callId: "call_1", output: "Process running with session ID 4242" }]);
    await fetch(`${mock.url.replace(/\/v1$/, "")}/telemetry`, { method: "POST", body: "{}" });
    expect(mock.other).toEqual(["POST /telemetry"]);
  });
});

// Runs only with CODEX_BIN set to a Codex CLI (the entry tests' runner; see README.md). Shows the harness end to end: a
// PreToolUse deny hook blocks a scripted shell command even with the sandbox and approvals fully open.
const CODEX = process.env["CODEX_BIN"];
describe.runIf(!!CODEX && existsSync(CODEX))("Codex CLI against the mock", () => {
  it("a PreToolUse deny hook blocks exec_command; the model gets the refusal; nothing runs", async () => {
    dir = mkdtempSync(join(tmpdir(), "codex-mock-"));
    const home = join(dir, "home"), work = join(dir, "work"), marker = join(dir, "marker"), hook = join(dir, "hook.sh");
    mkdirSync(home); mkdirSync(work);
    writeFileSync(hook, `#!/bin/sh\ncat >/dev/null\necho '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"refused by test"}}'\n`, { mode: 0o755 });
    writeFileSync(join(home, "hooks.json"), JSON.stringify({ hooks: { PreToolUse: [{ matcher: ".*", hooks: [{ type: "command", command: hook, timeout: 30 }] }] } }));
    mock = await startResponsesMock([{ call: { name: "exec_command", args: { cmd: `touch ${marker}` } } }, { text: "after" }]);
    // Async: the mock runs in this process, so a synchronous exec would block it.
    await new Promise<void>((done) => {
      const child = execFile(CODEX!, ["exec", "--json", "--skip-git-repo-check", "--ephemeral", "--ignore-user-config", "--dangerously-bypass-hook-trust",
        "-s", "danger-full-access", "-c", 'approval_policy="never"', "-c", 'model_provider="mock"',
        "-c", `model_providers.mock={name="mock",base_url="${mock!.url}",wire_api="responses",env_key="MOCK_KEY"}`, "-m", "gpt-5.5", "go"],
      { cwd: work, env: { ...process.env, CODEX_HOME: home, MOCK_KEY: "x" }, timeout: 60_000 }, () => done()); // the exit code isn't what this checks
      child.stdin?.end();
    });
    expect(existsSync(marker)).toBe(false);
    expect(toolOutputs(mock.requests[1]?.body).map((o) => o.output).join("\n")).toMatch(/blocked by PreToolUse hook: refused by test/);
  }, 90_000);
});
