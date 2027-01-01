// #634 audit, the agent side: the Claude runner offers request_browser_help as an MCP tool when the browser is on, and the
// orcie MCP server (built mcp.js, with the ORCIE_TOOL_ALLOW claudeArgs gives it) lists it and forwards a call to the service
// under its bare name, which is what the server decides as a platform tool after vault_get. The server side (the turn, the
// egress rules, the refusal text, no secrets) is in packages/server/test/browser/d634-audit.test.ts. A met criterion is a
// plain `it`; a gap would be `it.fails` with the reason above it.
// Author: [automapal-orcie-be-2]
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BROWSER_HELP_TOOL, claudeArgs, toolAllowed } from "../src/claude.js";

const tools = { url: "http://127.0.0.1:7000/tool", token: "t" };
const mcpAllow = (args: string[]) => JSON.parse(args[args.indexOf("--mcp-config") + 1]!).mcpServers.orcie.env.ORCIE_TOOL_ALLOW as string;
const allowed = (args: string[]) => args[args.indexOf("--allowedTools") + 1]!.split(",");

describe("#634 audit: the MCP way to request_browser_help", () => {
  let out: string;
  beforeAll(() => { out = mkdtempSync(join(tmpdir(), "d634-mcp-")); execFileSync("npx", ["tsc", "-p", "tsconfig.build.json", "--outDir", out], { cwd: join(import.meta.dirname, "..") }); }, 60_000);
  afterAll(() => rmSync(out, { recursive: true, force: true }));

  /** Runs the built MCP server with this allow list; lists its tools and calls request_browser_help. */
  async function mcp(allow: string) {
    const seen: Array<{ name: string; args: unknown }> = [];
    const svc = createServer((req, res) => { let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => { seen.push(JSON.parse(b)); res.end(JSON.stringify({ ok: true, result: "The owner handed your browser back. Carry on." })); }); });
    svc.listen(0, "127.0.0.1"); await once(svc, "listening");
    const child = spawn("node", [join(out, "mcp.js")], { env: { ORCIE_TOOL_URL: `http://127.0.0.1:${(svc.address() as AddressInfo).port}/tool`, ORCIE_TURN_TOKEN: "turn-1", ORCIE_TOOL_ALLOW: allow, PATH: process.env["PATH"]! } });
    try {
      const lines: any[] = []; let buf = "";
      child.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { lines.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
      const ask = async (m: object, n: number) => { child.stdin.write(JSON.stringify(m) + "\n"); while (lines.length < n) await new Promise((r) => setTimeout(r, 10)); return lines[n - 1]; };
      await ask({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }, 1);
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
      const listed = (await ask({ jsonrpc: "2.0", id: 2, method: "tools/list" }, 2)).result.tools.map((t: { name: string }) => t.name) as string[];
      const call = await ask({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "request_browser_help", arguments: { reason: "a CAPTCHA" } } }, 3);
      return { listed, call, seen };
    } finally { child.kill(); svc.close(); }
  }

  it("4: with the browser on, the runner offers mcp__orcie__request_browser_help and the MCP server forwards it by its bare name", async () => {
    const on = claudeArgs({ prompt: "p", model: "sonnet", tools, system: "base", web: true, browser: true });
    expect(allowed(on)).toContain(BROWSER_HELP_TOOL);
    expect(toolAllowed(BROWSER_HELP_TOOL, true, true)).toBe(true); // the PreToolUse hook's own list
    const got = await mcp(mcpAllow(on));
    expect(got.listed).toContain("request_browser_help");
    expect(got.call.result).toEqual({ content: [{ type: "text", text: "The owner handed your browser back. Carry on." }], isError: false });
    expect(got.seen).toEqual([{ name: "request_browser_help", args: { reason: "a CAPTCHA" } }]);
  }, 60_000);

  it("4 (control): with the browser off, it is neither offered nor served", async () => {
    const off = claudeArgs({ prompt: "p", model: "sonnet", tools, system: "base", web: true });
    expect(allowed(off)).not.toContain(BROWSER_HELP_TOOL);
    const got = await mcp(mcpAllow(off));
    expect(got.listed).toContain("vault_get");
    expect(got.listed).not.toContain("request_browser_help");
    expect(got.call.error.message).toBe("unknown tool");
    expect(got.seen).toEqual([]);
  }, 60_000);
});
