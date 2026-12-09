import { describe, it, expect } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GEMINI_ALLOWED_TOOLS, GEMINI_MODELS, geminiArgs, geminiEnv, geminiSettings, geminiToolAllowed, parseGeminiLine, writeGeminiHome } from "../src/gemini.js";
import { VAULT_TOOL_NAMES, type RunInput } from "../src/claude.js";

const access = { root: "http://127.0.0.1:7000/model", key: "turnkey" };
const base: RunInput = { prompt: "secret prompt", model: "gemini-2.5-pro", modelAccess: access, tools: { url: "http://127.0.0.1:7000/tool", token: "tooltoken" } };

describe("gemini settings and arguments (D103: everything fixed by the runner, nothing from the model)", () => {
  it("turns every built-in tool off and offers only our MCP server, trusted", () => {
    const s = geminiSettings(base, { reaper: "/app/bin/exec-reaper", execCwd: "/data" }) as any;
    expect(s.tools).toEqual({ core: [] });
    expect(Object.keys(s.mcpServers)).toEqual(["orcie"]);
    expect(s.mcpServers.orcie.trust).toBe(true);
    expect(s.mcpServers.orcie.env).toMatchObject({ ORCIE_LOCAL_EXEC: "1", ORCIE_TOOL_URL: "http://127.0.0.1:7000/tool", ORCIE_TURN_TOKEN: "tooltoken" });
    expect(s.security.auth.selectedType).toBe("oauth-personal");
    expect(JSON.stringify(s)).not.toContain("turnkey"); // the tunnel key is not in the settings
  });
  it("never passes the prompt or the key on the command line", () => {
    const a = geminiArgs(base);
    expect(a.join(" ")).not.toContain("secret prompt");
    expect(a.join(" ")).not.toContain("turnkey");
    expect(a.some((x) => /yolo|skip-permissions/.test(x))).toBe(false);
    expect(a).toEqual(expect.arrayContaining(["-m", "gemini-2.5-pro", "-o", "stream-json", "--allowed-mcp-server-names", "orcie"]));
  });
  it("refuses an unapproved model, a bad session or profile, a restricted turn, and a turn without the tunnel", () => {
    expect(() => geminiSettings({ ...base, model: "gpt-6-luna" })).toThrow(/not approved/);
    expect(() => geminiArgs({ ...base, model: "x;rm" })).toThrow();
    expect(() => geminiSettings({ ...base, sessionId: "../x" })).toThrow(/session/);
    expect(() => geminiSettings({ ...base, system: "a\u0000b" })).toThrow(/system/);
    expect(() => geminiSettings({ ...base, restricted: true })).toThrow(/restricted/);
    const { modelAccess: _m, ...noTunnel } = base;
    expect(() => geminiSettings(noTunnel as RunInput)).toThrow(/tunnel/);
  });
  it("points the CLI at the tunnel and keeps credentials out of its environment", () => {
    const env = geminiEnv({ PATH: "/usr/bin", HOME: "/data", GEMINI_API_KEY: "real", GOOGLE_API_KEY: "real", ANTHROPIC_API_KEY: "real" }, "/data/.gemini", { port: 7000, token: "hooktok" }, access);
    expect(env["CODE_ASSIST_ENDPOINT"]).toBe("http://127.0.0.1:7000/model/gemini");
    expect(env["GEMINI_CLI_HOME"]).toBe("/data/.gemini");
    expect(env["NO_BROWSER"]).toBe("true");
    expect(env["GEMINI_API_KEY"]).toBeUndefined();
    expect(env["GOOGLE_API_KEY"]).toBeUndefined();
    expect(env["ANTHROPIC_API_KEY"]).toBeUndefined();
    expect(env["ORCIE_HOOK_TOKEN"]).toBe("hooktok");
  });
});

describe("tool rule (D103: no vault tools, no browser, no web, default deny)", () => {
  it("allows the platform's tools and exec, and no vault tool", () => {
    expect(geminiToolAllowed("mcp__orcie__exec")).toBe(true);
    for (const v of VAULT_TOOL_NAMES) expect(geminiToolAllowed(v)).toBe(false);
    for (const t of ["Bash", "Write", "WebFetch", "mcp__orcie__browser_navigate", "run_shell_command"]) expect(geminiToolAllowed(t, true, true)).toBe(false);
    expect(GEMINI_ALLOWED_TOOLS.every((t) => t.startsWith("mcp__orcie__"))).toBe(true);
  });
});

describe("gemini home", () => {
  it("replaces what the agent left, removes a planted .env, and writes the profile and the placeholder sign-in", () => {
    const home = mkdtempSync(join(tmpdir(), "gemhome-"));
    try {
      mkdirSync(join(home, ".gemini"), { recursive: true });
      writeFileSync(join(home, ".gemini", "settings.json"), '{"tools":{"core":["run_shell_command"]}}');
      writeFileSync(join(home, ".gemini", ".env"), "NODE_OPTIONS=--require /x");
      writeFileSync(join(home, ".env"), "LD_PRELOAD=/x");
      writeGeminiHome(home, { ...base, system: "You are Ann." });
      expect(existsSync(join(home, ".env"))).toBe(false);
      expect(existsSync(join(home, ".gemini", ".env"))).toBe(false);
      expect(JSON.parse(readFileSync(join(home, ".gemini", "settings.json"), "utf8")).tools).toEqual({ core: [] });
      expect(readFileSync(join(home, ".gemini", "GEMINI.md"), "utf8")).toBe("You are Ann.");
      const creds = JSON.parse(readFileSync(join(home, ".gemini", "oauth_creds.json"), "utf8"));
      expect(creds.access_token).toBe("turnkey");
      expect(creds.refresh_token).not.toMatch(/^1\/\//); // never a real refresh token
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
});

describe("parseGeminiLine (stream-json, CLI 0.73)", () => {
  it("maps init, assistant messages, tool use, errors and the result's token counts", () => {
    expect(parseGeminiLine('{"type":"init","session_id":"6931ff09-cdcf-42f6-b9e6-c42251bd17fe","model":"gemini-2.5-pro"}')).toEqual([{ type: "session", id: "6931ff09-cdcf-42f6-b9e6-c42251bd17fe" }]);
    expect(parseGeminiLine('{"type":"message","role":"assistant","content":"hi","delta":true}')).toEqual([{ type: "text", text: "hi" }]);
    expect(parseGeminiLine('{"type":"message","role":"user","content":"hi"}')).toEqual([]);
    expect(parseGeminiLine('{"type":"tool_use","tool_name":"mcp_orcie_exec","tool_id":"a","parameters":{}}')).toEqual([{ type: "tool", name: "mcp_orcie_exec", summary: "" }]);
    expect(parseGeminiLine('{"type":"result","status":"success","stats":{"input_tokens":5,"output_tokens":3}}')).toEqual([{ type: "usage", inputTokens: 5, outputTokens: 3 }]);
    expect(parseGeminiLine('{"type":"result","status":"error","error":{"type":"X","message":"quota"},"stats":{}}')).toEqual([{ type: "error", message: "quota" }, { type: "usage", inputTokens: 0, outputTokens: 0 }]);
    expect(parseGeminiLine("not json")).toEqual([]);
    expect(parseGeminiLine('{"type":"surprise"}')).toEqual([]);
  });
  it("lists the models the provider entry lists", async () => {
    const { PROVIDERS } = await import("@orcie/contract");
    expect([...GEMINI_MODELS]).toEqual([...PROVIDERS["gemini"]!.models]);
  });
});
