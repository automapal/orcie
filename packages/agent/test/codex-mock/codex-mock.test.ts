import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
// A relative import, so the agent image keeps no dependency on the contract package (test-only).
import { PROVIDERS } from "../../../contract/src/providers.js";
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

// Runs only with CODEX_BIN set to a Codex CLI (the entry tests' runner; see README.md). In CI's codex-gate job
// CODEX_REQUIRED=1 is set too: there a missing or broken Codex fails, never skips (QA's condition 1).
// The cases run once per OpenAI model in PROVIDERS (QA's condition 3), plus the harness model, so a model added to the
// list gets its own run. A model passes only with its own recorded run.
const CODEX = process.env["CODEX_BIN"];
const REQUIRED = process.env["CODEX_REQUIRED"] === "1";
const HARNESS_MODEL = "gpt-5.5";
const MODELS = [...new Set([HARNESS_MODEL, ...(PROVIDERS["openai"]?.models ?? [])])];

describe.runIf(REQUIRED)("codex-gate preconditions", () => {
  it("CODEX_BIN points at a Codex CLI that starts", async () => {
    expect(CODEX, "CODEX_BIN must be set in the codex-gate job").toBeTruthy();
    expect(existsSync(CODEX!), `no Codex at ${CODEX}`).toBe(true);
    const out = await new Promise<string>((done) => execFile(CODEX!, ["--version"], { timeout: 30_000 }, (_e, so) => done(String(so))));
    expect(out).toMatch(/^codex-cli \d+\.\d+\.\d+/);
  });
});

describe.runIf(REQUIRED || (!!CODEX && existsSync(CODEX)))("Codex CLI against the mock", () => {
  it.each(MODELS)("%s: a PreToolUse deny hook blocks exec_command; the model gets the refusal; nothing runs", async (model) => {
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
        "-c", `model_providers.mock={name="mock",base_url="${mock!.url}",wire_api="responses",env_key="MOCK_KEY"}`, "-m", model, "go"],
      { cwd: work, env: { ...process.env, CODEX_HOME: home, MOCK_KEY: "x" }, timeout: 60_000 }, () => done()); // the exit code isn't what this checks
      child.stdin?.end();
    });
    expect(existsSync(marker)).toBe(false);
    expect(toolOutputs(mock.requests[1]?.body).map((o) => o.output).join("\n")).toMatch(/blocked by PreToolUse hook: refused by test/);
  }, 90_000);

  // Codex's file edit is a freeform tool. With its shell off (option c, row P), the hook still sees every apply_patch as
  // tool_name "apply_patch" with the patch in tool_input.command, and a deny stops the write.
  it.each(MODELS)("%s: with shell_tool off, a deny hook blocks apply_patch; no file is written", async (model) => {
    dir = mkdtempSync(join(tmpdir(), "codex-mock-"));
    const home = join(dir, "home"), work = join(dir, "work"), hook = join(dir, "hook.sh"), seen = join(dir, "seen.jsonl");
    mkdirSync(home); mkdirSync(work);
    writeFileSync(hook, `#!/bin/sh
cat >> '${seen}'
echo >> '${seen}'
echo '{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"refused by test"}}'
`, { mode: 0o755 });
    writeFileSync(join(home, "hooks.json"), JSON.stringify({ hooks: { PreToolUse: [{ matcher: ".*", hooks: [{ type: "command", command: hook, timeout: 30 }] }] } }));
    mock = await startResponsesMock([{ custom: { name: "apply_patch", input: "*** Begin Patch\n*** Add File: patched.txt\n+hello\n*** End Patch\n" } }, { text: "after" }]);
    await new Promise<void>((done) => {
      const child = execFile(CODEX!, ["exec", "--json", "--skip-git-repo-check", "--ephemeral", "--ignore-user-config", "--dangerously-bypass-hook-trust",
        "-s", "danger-full-access", "-c", 'approval_policy="never"', "--disable", "shell_tool", "-c", 'model_provider="mock"',
        "-c", `model_providers.mock={name="mock",base_url="${mock!.url}",wire_api="responses",env_key="MOCK_KEY"}`, "-m", model, "go"],
      { cwd: work, env: { ...process.env, CODEX_HOME: home, MOCK_KEY: "x" }, timeout: 60_000 }, () => done());
      child.stdin?.end();
    });
    expect(offeredTools(mock.requests[0]?.body)).not.toContain("write_stdin");
    expect(offeredTools(mock.requests[0]?.body)).not.toContain("exec_command");
    expect(existsSync(join(work, "patched.txt"))).toBe(false);
    const calls = readFileSync(seen, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { tool_name: string; tool_input: { command: string } });
    expect(calls.map((c) => c.tool_name)).toEqual(["apply_patch"]);
    expect(calls[0]!.tool_input.command).toContain("*** Add File: patched.txt");
  }, 90_000);
});
