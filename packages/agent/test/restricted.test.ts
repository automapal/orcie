import { describe, expect, it } from "vitest";
import { claudeArgs, RESTRICTED_DENIED } from "../src/claude.js";

const tools = { url: "http://x/tool", token: "t".repeat(24) };
const flag = (a: string[], f: string) => a[a.indexOf(f) + 1];

describe("restricted turn: the real Claude argument list (C3, D81)", () => {
  const a = claudeArgs({ prompt: "p", model: "claude-sonnet-4-5", tools, restricted: true, web: true, browser: true, images: ["/data/files/x.png"], system: "profile" });
  it("starts the CLI with no built-in tools and nothing allowed", () => {
    expect(flag(a, "--tools")).toBe("");
    expect(a).not.toContain("--allowedTools");
    for (const t of ["Bash", "Read", "Write", "Edit", "WebFetch", "WebSearch", "ToolSearch"]) expect(flag(a, "--disallowedTools")!.split(",")).toContain(t);
    expect(RESTRICTED_DENIED).toContain("Task");
  });
  it("starts no MCP server at all and ignores every other config", () => {
    expect(a).toContain("--strict-mcp-config");
    const cfg = JSON.parse(flag(a, "--mcp-config")!) as { mcpServers: Record<string, unknown> };
    expect(cfg.mcpServers).toEqual({});
    expect(a.join(" ")).not.toMatch(/ORCIE_TOOL|mcp__orcie/);
    expect(flag(a, "--setting-sources")).toBe("");
  });
  it("is never resumed, never skips permissions, never gets the browser or web tools", () => {
    expect(a).not.toContain("--resume");
    expect(a.join(" ")).not.toMatch(/dangerously|skip-permissions|bypass/);
    expect(flag(a, "--mcp-config")).not.toMatch(/browser/);
  });
  it("#199 writes no transcript to disk, so the agent's other turns can't read the peer's text from ~/.claude", () => {
    expect(a).toContain("--no-session-persistence");
    expect(claudeArgs({ prompt: "p", model: "claude-sonnet-4-5", tools })).not.toContain("--no-session-persistence"); // a normal turn is resumed later
  });
  it("refuses a resumed restricted turn", () => {
    expect(() => claudeArgs({ prompt: "p", model: "claude-sonnet-4-5", tools, restricted: true, sessionId: "0b0e8f3a-5a4d-4e7b-9c1a-0d2e4f6a8b1c" })).toThrow(/never resumed/);
  });
  it("leaves a normal turn unchanged", () => {
    const n = claudeArgs({ prompt: "p", model: "claude-sonnet-4-5", tools });
    expect(n).not.toContain("--tools");
    expect(n).not.toContain("--strict-mcp-config");
    expect(flag(n, "--allowedTools")).toContain("Bash");
  });
});

import { codexArgs } from "../src/codex.js";
describe("restricted turn: Codex", () => {
  it("is refused until the runner can switch its tools off", () => {
    expect(() => codexArgs({ prompt: "p", model: "gpt-5", tools, restricted: true, modelAccess: { root: "http://x", key: "k" } })).toThrow();
  });
});

import { once } from "node:events";
import { createAgentService } from "../src/service.js";
import { createClaudeRunner, toolAllowed, withDecide } from "../src/claude.js";
describe("capabilities, asked before any prompt is sent", () => {
  const ask = async (runner: ReturnType<typeof withDecide>) => {
    const srv = createAgentService({ token: "t".repeat(24), runner });
    srv.listen(0, "127.0.0.1"); await once(srv, "listening");
    try {
      const port = (srv.address() as { port: number }).port;
      const r = await fetch(`http://127.0.0.1:${port}/capabilities`);
      return { status: r.status, body: await r.json() };
    } finally { srv.close(); }
  };
  it("the Claude runner says restricted: true", async () => {
    expect(await ask(createClaudeRunner())).toEqual({ status: 200, body: { restricted: true } });
  });
  it("a runner that can't switch its tools off says false", async () => {
    async function* none() { /* no lines */ }
    expect(await ask(withDecide(none, toolAllowed))).toEqual({ status: 200, body: { restricted: false } });
  });
});

describe("the X-Orcie-Restricted header (C3, QA): only a restricted turn on a restricted runner carries it", () => {
  const TOKEN = "t".repeat(24);
  const turn = async (runnerRestricted: boolean, body: Record<string, unknown>) => {
    async function* lines() { yield { type: "session" as const, id: "s1" }; yield { type: "text" as const, text: "ok" }; }
    const runner = Object.assign(lines as unknown as ReturnType<typeof withDecide>, { restricted: runnerRestricted, decide: toolAllowed });
    const srv = createAgentService({ token: TOKEN, runner });
    srv.listen(0, "127.0.0.1"); await once(srv, "listening");
    try {
      const port = (srv.address() as { port: number }).port;
      const r = await fetch(`http://127.0.0.1:${port}/turn`, { method: "POST", headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" }, body: JSON.stringify({ prompt: "hi", model: "sonnet", ...body }) });
      const text = await r.text();
      return { status: r.status, header: r.headers.get("x-orcie-restricted"), text };
    } finally { srv.close(); }
  };
  it("a normal turn has no header, even on a runner that supports restricted turns", async () => {
    const r = await turn(true, {});
    expect(r.status).toBe(200);
    expect(r.header).toBeNull();
  });
  it("a restricted turn on a restricted runner carries it", async () => {
    const r = await turn(true, { restricted: true });
    expect(r.status).toBe(200);
    expect(r.header).toBe("1");
  });
  it("a restricted turn on a runner that can't switch tools off is a 400 with no stream", async () => {
    const r = await turn(false, { restricted: true });
    expect(r.status).toBe(400);
    expect(r.header).toBeNull();
    expect(r.text).not.toContain("session");
  });
});
