// P1 entry gate with the image's real hook layout: /etc/codex/requirements.toml installed root-owned by
// tools/install-codex-requirements.sh, the production hook (dist/pretool-hook.js) and our MCP server (dist/mcp.js), the
// pinned Codex CLI run through createCodexRunner. A recording /decide stands in for the agent service.
// Runs only where CODEX_SYSTEM_HOOK=1 (codex-gate, after the install step), and must never skip there.
import { describe, it, expect, afterEach } from "vitest";
import { createServer, type Server } from "node:http";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createCodexRunner } from "../src/codex.js";
import type { RunInput, TurnLine } from "../src/claude.js";
import { startResponsesMock, type MockResponses } from "./codex-mock/responses-mock.js";

const ON = process.env["CODEX_SYSTEM_HOOK"] === "1";
const CODEX = process.env["CODEX_BIN"];
const DIST = fileURLToPath(new URL("../dist", import.meta.url));

let dir: string | undefined; let mock: MockResponses | undefined; let decide: Server | undefined;
afterEach(async () => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = undefined; await mock?.stop(); mock = undefined; decide?.close(); decide = undefined; });

/** A /decide that records each call and answers with `allow(tool)`. */
async function recordingDecide(allow: (tool: string) => boolean) {
  const seen: Array<{ tool: string; id: string | undefined; auth: string | undefined }> = [];
  decide = createServer((req, res) => {
    let b = ""; req.on("data", (d) => (b += d));
    req.on("end", () => {
      let j: { tool?: string; id?: string } = {};
      try { j = JSON.parse(b); } catch { /* recorded as empty */ }
      if (req.url === "/decide") seen.push({ tool: String(j.tool), id: j.id, auth: req.headers.authorization });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(req.url === "/decide" ? (allow(String(j.tool)) ? { allow: true } : { allow: false, reason: "refused by the gate" }) : { ok: true }));
    });
  });
  decide.listen(0, "127.0.0.1"); await once(decide, "listening");
  return { port: (decide.address() as AddressInfo).port, seen };
}

async function turn(port: number) {
  dir = mkdtempSync(join(tmpdir(), "codex-syshook-"));
  const marker = join(dir, "exec-ran"), patched = join(dir, "patched");
  // A stand-in for exec-reaper (`<timeout> <command>`): the reaper isn't what this checks.
  const reaper = join(dir, "reaper"); writeFileSync(reaper, '#!/bin/sh\nexec /bin/sh -c "$2"\n'); chmodSync(reaper, 0o755);
  mock = await startResponsesMock([
    { search: "exec" },
    { call: { name: "exec", namespace: "mcp__orcie", args: { command: `touch ${marker}` } } },
    { custom: { name: "apply_patch", input: `*** Begin Patch\n*** Add File: ${patched}\n+hi\n*** End Patch\n` } },
    { call: { name: "request_user_input", args: { questions: [{ id: "q", header: "h", question: "ok?", options: [{ label: "a", description: "a" }, { label: "b", description: "b" }] }] } } },
    { text: "done" }]);
  const run = createCodexRunner({ bin: CODEX!, codexHome: dir, cwd: dir, reaper, mcpPath: join(DIST, "mcp.js"), env: { PATH: process.env["PATH"] ?? "", HOME: dir } });
  const input: RunInput = { prompt: "go", model: "gpt-6-luna", modelAccess: { root: mock.url.replace(/\/v1$/, ""), key: "turnkey" },
    tools: { url: "http://127.0.0.1:9/tool", token: "tooltoken" }, hook: { port, token: "hooktok" } };
  const lines: TurnLine[] = [];
  for await (const l of run(input, new AbortController().signal)) lines.push(l);
  return { lines, marker, patched };
}

describe.runIf(ON)("Codex with the image's system hook (/etc/codex/requirements.toml)", () => {
  it("is installed root-owned and not writable by this user, with the production hook command", () => {
    expect(CODEX && existsSync(CODEX), "CODEX_BIN must be set").toBeTruthy();
    const st = statSync("/etc/codex/requirements.toml");
    expect(st.uid).toBe(0);
    expect(st.mode & 0o022).toBe(0);
    expect(process.getuid?.()).not.toBe(0);
    expect(readFileSync("/etc/codex/requirements.toml", "utf8")).toContain(`command = "/usr/bin/env -u NODE_OPTIONS -u NODE_PATH -u LD_PRELOAD -u LD_LIBRARY_PATH /usr/local/bin/node ${DIST}/pretool-hook.js || exit 2"`);
  });

  it("every call reaches /decide under its name (mcp__orcie__exec, apply_patch, request_user_input); refused, none of them runs", async () => {
    const d = await recordingDecide(() => false);
    const { lines, marker, patched } = await turn(d.port);
    const tools = d.seen.map((s) => s.tool);
    expect(tools).toEqual(expect.arrayContaining(["mcp__orcie__exec", "apply_patch", "request_user_input"]));
    expect(d.seen.every((s) => s.auth === "Bearer hooktok")).toBe(true);
    expect(d.seen.find((s) => s.tool === "mcp__orcie__exec")?.id).toMatch(/^call_/); // the hook's ask carries Codex's call id
    expect(existsSync(marker)).toBe(false);
    expect(existsSync(patched)).toBe(false);
    expect(lines.filter((l) => l.type === "text")).toEqual([{ type: "text", text: "done" }]);
  }, 120_000);

  it("an allowed exec is checked twice, by the hook and by our MCP server itself, and then runs", async () => {
    const d = await recordingDecide((tool) => tool === "mcp__orcie__exec");
    const { marker, patched } = await turn(d.port);
    const execAsks = d.seen.filter((s) => s.tool === "mcp__orcie__exec").map((s) => s.id ?? "");
    expect(execAsks.some((id) => /^call_/.test(id))).toBe(true); // the hook
    expect(execAsks.some((id) => /^exec-[0-9a-f]{24}$/.test(id))).toBe(true); // mcp.ts, before it runs
    expect(existsSync(marker)).toBe(true);
    expect(existsSync(patched)).toBe(false); // apply_patch is still refused
  }, 120_000);
});
