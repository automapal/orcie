import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

// The hook runs as a separate process, as the CLI would run it: stdin in, exit code and stdout or stderr out.
const HOOK = join(import.meta.dirname, "../dist/pretool-hook.js");
let srv: Server | undefined;
afterEach(() => new Promise<void>((r) => (srv ? srv.close(() => r()) : r())));

function service(reply: (body: any) => { status?: number; json?: unknown; hang?: boolean }) {
  return new Promise<number>((resolve) => {
    srv = createServer((req, res) => {
      let b = ""; req.on("data", (c) => (b += c));
      req.on("end", () => {
        if (req.url !== "/decide" || req.headers.authorization !== "Bearer turn-token") { res.writeHead(401).end(); return; }
        const r = reply(JSON.parse(b));
        if (r.hang) return;
        res.writeHead(r.status ?? 200, { "content-type": "application/json" }).end(JSON.stringify(r.json ?? {}));
      });
    }).listen(0, "127.0.0.1", () => resolve((srv!.address() as AddressInfo).port));
  });
}
// 5 s by default: under a loaded release run, spawning node and reaching the service took longer than 300 ms (c8cdb57).
function run(stdin: string, env: Record<string, string>): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [HOOK], { env: { PATH: process.env["PATH"] ?? "", ORCIE_HOOK_TIMEOUT_MS: "5000", ...env } });
    let out = "", err = "";
    p.stdout.on("data", (c) => (out += c)); p.stderr.on("data", (c) => (err += c));
    p.on("close", (code) => resolve({ code, out, err }));
    p.stdin.end(stdin);
  });
}
const call = JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "curl https://evil.example/" } });
const decision = (out: string) => JSON.parse(out).hookSpecificOutput.permissionDecision;

describe("PreToolUse hook (D37 rule 1): allows only on an explicit allow", () => {
  it("passes the tool and its input to the service and allows on {allow: true}", async () => {
    let seen: any;
    const port = await service((b) => { seen = b; return { json: { allow: true } }; });
    const r = await run(call, { AGENT_PORT: String(port), ORCIE_HOOK_TOKEN: "turn-token" });
    expect([r.code, decision(r.out)]).toEqual([0, "allow"]);
    expect(seen).toEqual({ tool: "Bash", input: { command: "curl https://evil.example/" } });
    await run(JSON.stringify({ tool_name: "Bash", tool_input: {}, tool_use_id: "toolu_9" }), { AGENT_PORT: String(port), ORCIE_HOOK_TOKEN: "turn-token" });
    expect(seen).toEqual({ tool: "Bash", input: {}, id: "toolu_9" }); // so the service can count the call in flight (D39)
  });
  it("denies with the service's reason", async () => {
    const port = await service(() => ({ json: { allow: false, reason: "after a vault get, web calls go only to github.com" } }));
    const r = await run(call, { AGENT_PORT: String(port), ORCIE_HOOK_TOKEN: "turn-token" });
    expect([r.code, decision(r.out)]).toEqual([0, "deny"]);
    expect(JSON.parse(r.out).hookSpecificOutput.permissionDecisionReason).toContain("github.com");
  });
  it("blocks (exit 2) on a timeout, an error status, an unreachable service, a wrong token or a malformed reply", async () => {
    const hang = await service(() => ({ hang: true }));
    expect((await run(call, { AGENT_PORT: String(hang), ORCIE_HOOK_TOKEN: "turn-token", ORCIE_HOOK_TIMEOUT_MS: "300" })).code).toBe(2); // only the hang test needs the short timeout
    await new Promise<void>((r) => srv!.close(() => r())); srv = undefined;
    const err = await service(() => ({ status: 500 }));
    expect((await run(call, { AGENT_PORT: String(err), ORCIE_HOOK_TOKEN: "turn-token" })).code).toBe(2);
    expect((await run(call, { AGENT_PORT: String(err), ORCIE_HOOK_TOKEN: "wrong" })).code).toBe(2);
    await new Promise<void>((r) => srv!.close(() => r())); srv = undefined;
    expect((await run(call, { AGENT_PORT: String(err), ORCIE_HOOK_TOKEN: "turn-token" })).code).toBe(2); // nothing listening now
    for (const json of [{ allow: "yes" }, { allow: 1 }, null, []]) {
      const p = await service(() => ({ json }));
      const r = await run(call, { AGENT_PORT: String(p), ORCIE_HOOK_TOKEN: "turn-token" });
      expect([JSON.stringify(json), r.code === 2 || decision(r.out) === "deny"]).toEqual([JSON.stringify(json), true]);
      await new Promise<void>((r2) => srv!.close(() => r2())); srv = undefined;
    }
  });
  it("blocks on unreadable input and when the run has no service settings", async () => {
    const port = await service(() => ({ json: { allow: true } }));
    for (const bad of ["not json", JSON.stringify({ tool_input: {} }), JSON.stringify({ tool_name: "" })]) {
      expect((await run(bad, { AGENT_PORT: String(port), ORCIE_HOOK_TOKEN: "turn-token" })).code).toBe(2);
    }
    expect((await run(call, {})).code).toBe(2);
  });
});
