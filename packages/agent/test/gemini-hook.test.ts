import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { platformToolName } from "../src/gemini-hook.js";

// The Gemini BeforeTool hook runs as a separate process, as the CLI runs it: stdin in, exit code out (needs `npm run build`).
const HOOK = join(import.meta.dirname, "../dist/gemini-hook.js");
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
function run(stdin: string, env: Record<string, string>): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((resolve) => {
    // The hook's own ceiling (10 s) by default: 300 ms raced spawning node and the call on a loaded machine (release run, cccf489),
    // so an allow came back as a block. Only the "hang" case below asks for a short timeout, to test it.
    const p = spawn(process.execPath, [HOOK], { env: { PATH: process.env["PATH"] ?? "", ORCIE_HOOK_TIMEOUT_MS: "10000", ...env } });
    let out = "", err = "";
    p.stdout.on("data", (c) => (out += c)); p.stderr.on("data", (c) => (err += c));
    p.on("close", (code) => resolve({ code, out, err }));
    p.stdin.end(stdin);
  });
}
const mcp = (tool: string) => JSON.stringify({ hook_event_name: "BeforeTool", tool_name: `mcp_orcie_${tool}`, tool_input: { a: 1 }, mcp_context: { server_name: "orcie", tool_name: tool } });
const env = (port: number) => ({ AGENT_PORT: String(port), ORCIE_HOOK_TOKEN: "turn-token" });

describe("Gemini BeforeTool hook (D103): allows only on an explicit allow", () => {
  it("names an MCP call as the platform does, and asks the service about exactly that", async () => {
    expect(platformToolName({ tool_name: "mcp_orcie_exec", mcp_context: { server_name: "orcie", tool_name: "exec" } })).toBe("mcp__orcie__exec");
    expect(platformToolName({ tool_name: "run_shell_command" })).toBe("run_shell_command");
    expect(platformToolName({ tool_name: "mcp_x", mcp_context: { server_name: "a b", tool_name: "x" } })).toBeUndefined();
    let seen: any;
    const port = await service((b) => { seen = b; return { json: { allow: true } }; });
    const r = await run(mcp("exec"), env(port));
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).decision).toBe("allow");
    expect(seen).toEqual({ tool: "mcp__orcie__exec", input: { a: 1 } });
  });
  it("blocks (exit 2, with the reason) on a refusal, and on everything that isn't an explicit allow", async () => {
    const port = await service(() => ({ json: { allow: false, reason: "no vault for Gemini" } }));
    const denied = await run(mcp("vault_get"), env(port));
    expect([denied.code, JSON.parse(denied.out).decision, denied.err.trim()]).toEqual([2, "deny", "no vault for Gemini"]);
    for (const [name, reply] of [["status", { status: 500 }], ["allow not true", { json: { allow: "yes" } }], ["empty", { json: {} }], ["hang", { hang: true }]] as const) {
      const p = await service(() => reply);
      expect((await run(mcp("exec"), { ...env(p), ...(name === "hang" ? { ORCIE_HOOK_TIMEOUT_MS: "300" } : {}) })).code, name).toBe(2);
      await new Promise<void>((r) => srv!.close(() => r())); srv = undefined;
    }
    expect((await run("not json", env(port))).code).toBe(2);
    expect((await run(mcp("exec"), {})).code).toBe(2); // no service to ask
    expect((await run(mcp("exec"), { AGENT_PORT: "1", ORCIE_HOOK_TOKEN: "turn-token" })).code).toBe(2); // service unreachable
  });
});
