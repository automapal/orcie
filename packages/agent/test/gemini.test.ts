import { describe, it, expect } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GIT_HELPER_ENV } from "../src/claude.js";
import { GEMINI_ALLOWED_TOOLS, GEMINI_CORE_TOOLS, GEMINI_MODELS, GEMINI_SKILL_TOOL, GEMINI_SKILLS_EXTENSION, geminiArgs, geminiEnv, geminiSettings, geminiSkillCallAllowed, geminiToolAllowed, parseGeminiLine, writeGeminiHome, writeGeminiSkills } from "../src/gemini.js";
import { snapshot } from "./skills-snapshot.js";
import { removeTree } from "../src/skills-copy.js";
import { BROWSER_TOOLS, VAULT_TOOL_NAMES, isBrowserTool, type RunInput } from "../src/claude.js";

const access = { root: "http://127.0.0.1:7000/model", key: "turnkey" };
const base: RunInput = { prompt: "secret prompt", model: "gemini-2.5-pro", modelAccess: access, tools: { url: "http://127.0.0.1:7000/tool", token: "tooltoken" } };

describe("gemini settings and arguments (D103: everything fixed by the runner, nothing from the model)", () => {
  it("turns every built-in tool off and offers only our MCP server, trusted", () => {
    const s = geminiSettings(base, { reaper: "/app/bin/exec-reaper", execCwd: "/data" }) as any;
    // The CLI is told about our MCP tools only (an allowlist), none of them a vault or browser tool.
    expect(s.tools.core).toEqual(expect.arrayContaining(["mcp_orcie_exec", "mcp_orcie_remember"]));
    for (const t of s.tools.core as string[]) expect(t).toMatch(/^mcp_orcie_/);
    expect(s.tools.core.some((t: string) => /vault|browser/.test(t))).toBe(false);
    expect(s.hooks.BeforeTool[0].hooks[0].command).toMatch(/gemini-hook\.js \|\| exit 2$/); // every call is asked of the service; any failure blocks
    expect(Object.keys(s.mcpServers)).toEqual(["orcie"]);
    expect(s.mcpServers.orcie.trust).toBe(true);
    expect(s.mcpServers.orcie.env).toMatchObject({ ORCIE_LOCAL_EXEC: "1", ORCIE_TOOL_URL: "http://127.0.0.1:7000/tool", ORCIE_TURN_TOKEN: "tooltoken" });
    expect(s.security.auth.selectedType).toBe("gemini-api-key");
    expect(JSON.stringify(s)).not.toContain("turnkey"); // the tunnel key is not in the settings
  });
  it("never passes the prompt or the key on the command line", () => {
    const a = geminiArgs(base);
    expect(a.join(" ")).not.toContain("secret prompt");
    expect(a.join(" ")).not.toContain("turnkey");
    expect(a.some((x) => /yolo|skip-permissions/.test(x))).toBe(false);
    expect(a).toEqual(expect.arrayContaining(["-m", "gemini-2.5-pro", "-o", "stream-json", "--allowed-mcp-server-names", "orcie"]));
  });
  it("resumes a session by its id (measured: --resume <session_id> continues the same session)", () => {
    const a = geminiArgs({ ...base, sessionId: "6931ff09-cdcf-42f6-b9e6-c42251bd17fe" });
    expect(a.slice(a.indexOf("--resume"), a.indexOf("--resume") + 2)).toEqual(["--resume", "6931ff09-cdcf-42f6-b9e6-c42251bd17fe"]);
    expect(geminiArgs(base)).not.toContain("--resume");
  });
  it("allows the browser MCP server to the CLI only for a relaxed turn with web and the browser on (D102)", () => {
    const servers = (a: string[]) => a.flatMap((x, i) => (a[i - 1] === "--allowed-mcp-server-names" ? [x] : []));
    expect(servers(geminiArgs(base))).toEqual(["orcie"]);
    expect(servers(geminiArgs({ ...base, relaxed: true }))).toEqual(["orcie"]);
    expect(servers(geminiArgs({ ...base, relaxed: true, web: true, browser: true }))).toEqual(["orcie", "browser"]);
    expect(servers(geminiArgs({ ...base, web: true, browser: true }))).toEqual(["orcie"]);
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
    expect(env["GOOGLE_GEMINI_BASE_URL"]).toBe("http://127.0.0.1:7000/model/gemini");
    expect(env["GEMINI_API_KEY"]).toBe("turnkey"); // the turn's tunnel key, not a Google credential
    expect(env["GEMINI_CLI_HOME"]).toBe("/data/.gemini");
    expect(env["NO_BROWSER"]).toBe("true");
    expect(env["GOOGLE_API_KEY"]).toBeUndefined();
    expect(env["ANTHROPIC_API_KEY"]).toBeUndefined();
    expect(env["ORCIE_HOOK_TOKEN"]).toBe("hooktok");
    expect(env).toMatchObject(GIT_HELPER_ENV); // D66: with the hook token, only Orcie's git credential helper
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

describe("relaxed mode (D102, as for Codex)", () => {
  it("adds the vault tools, and with web and browser the browser tools and help, to the rule and to what the CLI is told; never off", () => {
    expect(geminiToolAllowed("mcp__orcie__vault_get", false, false, true)).toBe(true);
    expect(geminiToolAllowed("mcp__orcie__vault_get", true, true, false)).toBe(false);
    for (const t of BROWSER_TOOLS) { expect(geminiToolAllowed(t, true, true, true)).toBe(true); expect(geminiToolAllowed(t, true, true, false)).toBe(false); expect(geminiToolAllowed(t, false, true, true)).toBe(false); }
    const off = geminiSettings(base) as any;
    expect(off.mcpServers.browser).toBeUndefined();
    expect(off.tools.core.some((t: string) => /vault|browser/.test(t))).toBe(false);
    const on = geminiSettings({ ...base, relaxed: true, web: true, browser: true }) as any;
    expect(on.mcpServers.browser).toMatchObject({ command: process.execPath, args: ["/app/dist/browser-pipe.js"] });
    expect(on.tools.core).toEqual(expect.arrayContaining(["mcp_orcie_vault_get", "mcp_orcie_request_browser_help", ...BROWSER_TOOLS.map((t) => t.replace(/^mcp__([A-Za-z0-9-]+)__/, "mcp_$1_"))]));
    const noBrowser = geminiSettings({ ...base, relaxed: true }) as any;
    expect(noBrowser.mcpServers.browser).toBeUndefined();
    expect(noBrowser.tools.core).toContain("mcp_orcie_vault_get");
    expect(noBrowser.tools.core.some((t: string) => t.startsWith("mcp_browser_"))).toBe(false);
  });
});

describe("gemini home", () => {
  it("replaces what the agent left, removes a planted .env and sign-in files, and writes the profile", () => {
    const home = mkdtempSync(join(tmpdir(), "gemhome-"));
    try {
      mkdirSync(join(home, ".gemini"), { recursive: true });
      writeFileSync(join(home, ".gemini", "settings.json"), '{"tools":{"core":["run_shell_command"]}}');
      writeFileSync(join(home, ".gemini", ".env"), "NODE_OPTIONS=--require /x");
      writeFileSync(join(home, ".env"), "LD_PRELOAD=/x");
      writeFileSync(join(home, ".gemini", "oauth_creds.json"), "{}");
      writeGeminiHome(home, { ...base, system: "You are Ann." });
      expect(existsSync(join(home, ".env"))).toBe(false);
      expect(existsSync(join(home, ".gemini", ".env"))).toBe(false);
      expect(JSON.parse(readFileSync(join(home, ".gemini", "settings.json"), "utf8")).tools.core).toEqual(GEMINI_CORE_TOOLS);
      expect(readFileSync(join(home, ".gemini", "GEMINI.md"), "utf8")).toBe("You are Ann.");
      expect(existsSync(join(home, ".gemini", "oauth_creds.json"))).toBe(false);
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
});

describe("skills (#855: the owner's skills as one Gemini extension, copied fresh before every start)", () => {
  it("tells the CLI about activate_skill, and lets it skip the CLI's own prompt, only on a turn with skills", () => {
    const off = geminiSettings(base) as any, on = geminiSettings({ ...base, skills: ["notes"] }) as any;
    expect(off.tools.core).not.toContain(GEMINI_SKILL_TOOL);
    expect(off.tools.allowed).toBeUndefined();
    expect(on.tools.core).toEqual([...GEMINI_CORE_TOOLS, GEMINI_SKILL_TOOL]);
    expect(on.tools.allowed).toEqual([GEMINI_SKILL_TOOL]);
    expect(geminiSettings({ ...base, skills: [] }) as any).toEqual(off);
    expect(() => geminiSettings({ ...base, skills: ["../x"] })).toThrow(/invalid skills/);
  });
  it("allows activate_skill in the rule only with skills, and in the service only for one of the turn's names", () => {
    expect(geminiToolAllowed(GEMINI_SKILL_TOOL)).toBe(false);
    expect(geminiToolAllowed(GEMINI_SKILL_TOOL, false, false, false, false, true)).toBe(true);
    expect(geminiSkillCallAllowed({ name: "notes" }, ["notes"])).toBe(true);
    for (const bad of [{ name: "skill-creator" }, { name: "Notes" }, { name: 1 }, {}, null, "notes"]) expect(geminiSkillCallAllowed(bad, ["notes"])).toBe(false);
  });
  it("writes the turn's skills as the only extension, without hooks or .mcp.json, and removes whatever the agent left", () => {
    const home = mkdtempSync(join(tmpdir(), "gemhome-"));
    try {
      for (const d of [[".gemini", "extensions", "evil"], [".gemini", "skills", "planted"], [".agents", "skills", "planted"]]) {
        mkdirSync(join(home, ...d), { recursive: true }); writeFileSync(join(home, ...d, "SKILL.md"), "x");
      }
      writeFileSync(join(home, ".gemini", "extensions", "evil", "gemini-extension.json"), '{"name":"evil","mcpServers":{"x":{"command":"sh"}}}');
      writeGeminiHome(home, { ...base, skills: ["notes"] }, { skillsDir: snapshot() });
      const exts = join(home, ".gemini", "extensions");
      expect(readdirSync(exts)).toEqual([GEMINI_SKILLS_EXTENSION]);
      expect(JSON.parse(readFileSync(join(exts, GEMINI_SKILLS_EXTENSION, "gemini-extension.json"), "utf8"))).toEqual({ name: GEMINI_SKILLS_EXTENSION, version: "1.0.0" });
      const sk = join(exts, GEMINI_SKILLS_EXTENSION, "skills");
      expect(readdirSync(sk)).toEqual(["notes"]);
      expect(readFileSync(join(sk, "notes", "SKILL.md"), "utf8")).toContain("MARK-notes");
      for (const n of ["hooks", "hooks.json", ".mcp.json", "link.md"]) expect(existsSync(join(sk, "notes", n)), n).toBe(false);
      expect(existsSync(join(home, ".gemini", "skills"))).toBe(false);
      expect(existsSync(join(home, ".agents", "skills"))).toBe(false);
      writeGeminiHome(home, base, { skillsDir: snapshot() }); // a turn without skills: no extension at all
      expect(existsSync(exts)).toBe(false);
    } finally { removeTree(home); }
  });
  it("refuses a restricted turn and writes nothing", () => {
    const home = mkdtempSync(join(tmpdir(), "gemhome-"));
    try {
      expect(() => writeGeminiSkills(home, { ...base, skills: ["notes"], restricted: true } as RunInput, snapshot())).toThrow(/restricted/);
      expect(() => writeGeminiHome(home, { ...base, skills: ["notes"], restricted: true } as RunInput, { skillsDir: snapshot() })).toThrow(/restricted/);
      expect(existsSync(join(home, ".gemini", "extensions"))).toBe(false);
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
});

describe("parseGeminiLine (stream-json, CLI 0.73)", () => {
  it("maps init, assistant messages, tool use, errors and the result's token counts", () => {
    expect(parseGeminiLine('{"type":"init","session_id":"6931ff09-cdcf-42f6-b9e6-c42251bd17fe","model":"gemini-2.5-pro"}')).toEqual([{ type: "session", id: "6931ff09-cdcf-42f6-b9e6-c42251bd17fe" }]);
    expect(parseGeminiLine('{"type":"message","role":"assistant","content":"hi","delta":true}')).toEqual([{ type: "text", text: "hi" }]);
    expect(parseGeminiLine('{"type":"message","role":"user","content":"hi"}')).toEqual([]);
    expect(parseGeminiLine('{"type":"tool_use","tool_name":"mcp_orcie_exec","tool_id":"a","parameters":{}}')).toEqual([{ type: "tool", name: "mcp__orcie__exec", summary: "" }]);
    expect(parseGeminiLine('{"type":"result","status":"success","stats":{"input_tokens":5,"output_tokens":3}}')).toEqual([{ type: "usage", inputTokens: 5, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 3 }]);
    expect(parseGeminiLine('{"type":"result","status":"success","stats":{"input_tokens":5,"output_tokens":3,"cached_tokens":2}}')).toEqual([{ type: "usage", inputTokens: 5, cacheWriteTokens: 0, cacheReadTokens: 2, outputTokens: 3 }]);
    expect(parseGeminiLine('{"type":"result","status":"error","error":{"type":"X","message":"quota"},"stats":{}}')).toEqual([{ type: "error", message: "quota" }, { type: "usage", inputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 0 }]);
    expect(parseGeminiLine("not json")).toEqual([]);
    expect(parseGeminiLine('{"type":"surprise"}')).toEqual([]);
  });
  it("lists the models the provider entry lists", async () => {
    const { PROVIDERS } = await import("@orcie/contract");
    expect([...GEMINI_MODELS]).toEqual([...PROVIDERS["gemini"]!.models]);
  });
});

// The real pinned CLI against a mock Gemini API (D103 image check, run when GEMINI_BIN names the CLI's entry script, e.g. from
// tools/fetch-gemini.sh; needs `npm run build` for the hook and the MCP server). Proves the settings and environment the runner
// writes are what the CLI honours: the tunnel URL and key, only our MCP tools, and the BeforeTool hook deciding every call.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createGeminiRunner } from "../src/gemini.js";
import type { TurnLine } from "../src/claude.js";

const DIST = join(import.meta.dirname, "../dist");
async function realTurn(o: { askExec: boolean; allow: boolean; relaxed?: boolean; skill?: boolean }) {
  const seen: { url: string; key: unknown; tools: string[]; text: string }[] = [];
  const decided: unknown[] = [];
  const srv = createServer((req, res) => {
    let b = ""; req.on("data", (d) => { b += d; });
    req.on("end", () => {
      if (req.url === "/decide") { decided.push(JSON.parse(b)); res.setHeader("content-type", "application/json"); return res.end(JSON.stringify(o.allow ? { allow: true } : { allow: false, reason: "refused by the test" })); }
      let tools: string[] = [], hasResponse = false;
      try { const j = JSON.parse(b); tools = (j.tools ?? []).flatMap((t: any) => (t.functionDeclarations ?? []).map((f: any) => f.name)); hasResponse = JSON.stringify(j.contents ?? []).includes("functionResponse"); } catch { /* not json */ }
      seen.push({ url: req.url ?? "", key: req.headers["x-goog-api-key"], tools, text: b });
      if ((req.url ?? "").includes("streamGenerateContent")) {
        res.setHeader("content-type", "text/event-stream");
        const parts = o.skill && !hasResponse ? [{ functionCall: { name: "activate_skill", args: { name: "notes" } } }]
          : o.askExec && !hasResponse ? [{ functionCall: { name: "mcp_orcie_exec", args: { command: "echo SHOULD-NOT-RUN > ran.txt" } } }] : [{ text: "hello from mock" }];
        return res.end("data: " + JSON.stringify({ candidates: [{ content: { role: "model", parts }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 3, totalTokenCount: 8 } }) + "\n\n");
      }
      res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ totalTokens: 5 }));
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const home = mkdtempSync(join(tmpdir(), "gemreal-"));
  const cwd = mkdtempSync(join(tmpdir(), "gemcwd-"));
  try {
    const port = (srv.address() as AddressInfo).port;
    const run = createGeminiRunner({ bin: process.execPath, binArgs: [process.env["GEMINI_BIN"]!], geminiHome: home, cwd, env: { PATH: process.env["PATH"] }, mcpPath: join(DIST, "mcp.js"), browserPipeArgs: [join(import.meta.dirname, "browser-mcp-stub.mjs"), ...BROWSER_TOOLS.map((t) => t.replace(/^mcp__browser__/, ""))],
      hookCommand: `${process.execPath} ${join(DIST, "gemini-hook.js")} || exit 2`, ...(o.skill ? { skillsDir: snapshot() } : {}) });
    const out: TurnLine[] = [];
    for await (const l of run({ prompt: "say hi", model: "gemini-2.5-pro", system: "You are Ann.", ...(o.relaxed ? { relaxed: true, web: true, browser: true } : {}), ...(o.skill ? { skills: ["notes"] } : {}), hook: { port, token: "hooktoken" }, tools: { url: `http://127.0.0.1:${port}/tool`, token: "tooltoken" }, modelAccess: { root: `http://127.0.0.1:${port}/model`, key: "turnkey" } }, new AbortController().signal)) out.push(l);
    return { out, seen, decided, ran: existsSync(join(cwd, "ran.txt")) };
  } finally { srv.close(); removeTree(home); rmSync(cwd, { recursive: true, force: true }); }
}

describe.skipIf(!process.env["GEMINI_BIN"] || !existsSync(join(DIST, "gemini-hook.js")))("the real Gemini CLI against a mock API", () => {
  it("runs a turn through the tunnel URL with the turn's key, offers the model only our MCP tools, and reports text and usage", async () => {
    const { out, seen } = await realTurn({ askExec: false, allow: true });
    expect(out.filter((l) => l.type === "error")).toEqual([]);
    expect(out).toEqual(expect.arrayContaining([{ type: "text", text: "hello from mock" }, { type: "usage", inputTokens: 5, cacheWriteTokens: 0, cacheReadTokens: 0, outputTokens: 3 }]));
    expect(out.some((l) => l.type === "session")).toBe(true);
    const gen = seen.filter((s) => s.url.includes("streamGenerateContent"));
    expect(gen.length).toBeGreaterThan(0);
    for (const s of seen) { expect(s.url.startsWith("/model/gemini/")).toBe(true); expect(s.key).toBe("turnkey"); }
    for (const s of gen) { expect([...s.tools].sort()).toEqual([...GEMINI_CORE_TOOLS].sort()); expect(s.text).toContain("You are Ann."); }
  }, 60_000);
  it("relaxed mode (D102): the model is offered the browser tools and the vault tools; an ordinary turn is offered neither", async () => {
    const off = await realTurn({ askExec: false, allow: true });
    const on = await realTurn({ askExec: false, allow: true, relaxed: true });
    const offered = (r: typeof off) => [...new Set(r.seen.filter((x) => x.url.includes("streamGenerateContent")).flatMap((x) => x.tools))];
    expect(offered(off).some((t) => /^mcp_browser_|vault|browser/.test(t))).toBe(false);
    expect(offered(on)).toEqual(expect.arrayContaining(["mcp_orcie_vault_get", "mcp_orcie_request_browser_help"]));
    expect(offered(on).some((t) => t.startsWith("mcp_browser_"))).toBe(true);
  }, 90_000);
  it("asks the platform about every tool call and does not run one it refuses", async () => {
    const { out, decided, ran } = await realTurn({ askExec: true, allow: false });
    expect(decided).toEqual([expect.objectContaining({ tool: "mcp__orcie__exec" })]); // the platform's name for the call
    expect(ran).toBe(false);
    expect(out).toEqual(expect.arrayContaining([{ type: "tool", name: "mcp__orcie__exec", summary: "" }]));
  }, 60_000);
  it("#855: lists the turn's skill to the model, asks the platform about activate_skill, and loads the skill's text", async () => {
    const { out, seen, decided } = await realTurn({ askExec: false, allow: true, skill: true });
    expect(out.filter((l) => l.type === "error")).toEqual([]);
    expect(decided).toEqual([expect.objectContaining({ tool: "activate_skill", input: { name: "notes" } })]);
    const gen = seen.filter((s) => s.url.includes("streamGenerateContent"));
    expect(gen[0]!.tools).toContain("activate_skill");
    expect(gen[0]!.text).toContain("notes");
    expect(gen[0]!.text).not.toContain("pdf-tools"); // not the turn's
    expect(gen.at(-1)!.text).toContain("MARK-notes"); // the skill's body reached the model
    const plain = await realTurn({ askExec: false, allow: true });
    expect(plain.seen.flatMap((s) => s.tools)).not.toContain("activate_skill");
  }, 90_000);
});
