// D114: the real host-agent pieces (no tmux needed). Author: automapal-backend-dev.
import { describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, statSync, utimesSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bareEnv, execRunner, hostAgentDir, hostLaunch, privateTempFiles, readTranscript, seedClaudeConfig, writeHostSettings } from "../../src/adapters/host-tmux.js";

const tmp = () => mkdtempSync(join(tmpdir(), "d114-"));
const mode = (p: string) => statSync(p).mode & 0o777;

describe("D114 host tmux adapter", () => {
  it("tmux gets a bare environment: none of the server's own variables reach it", async () => {
    const env = bareEnv({ PATH: "/usr/bin:/bin", HOME: "/h", ORCIE_SERVICE_TOKEN: "s3cret", ANTHROPIC_API_KEY: "k", AWS_SECRET_ACCESS_KEY: "a" });
    expect(env).toEqual({ PATH: "/usr/bin:/bin", HOME: "/h", TERM: "xterm-256color" });
    const r = await execRunner({ env: { PATH: process.env["PATH"] ?? "/usr/bin:/bin", ORCIE_SERVICE_TOKEN: "s3cret" } }).run("env", []);
    expect(r.code).toBe(0);
    expect(r.stdout).not.toContain("s3cret");
    expect((await execRunner().run("false", [])).code).not.toBe(0);
  });
  it("the agent's folder and its config and tmp folders are private; a bad id is refused before it becomes a path", () => {
    const data = tmp();
    const dir = hostAgentDir(data, "a-1");
    for (const p of [dir, join(dir, "config"), join(dir, "tmp")]) expect(mode(p)).toBe(0o700);
    expect(() => hostAgentDir(data, "../x")).toThrow();
  });
  it("typed-in batches go through a mode 600 file that is removed after", () => {
    const t = privateTempFiles(join(hostAgentDir(tmp(), "a-1"), "tmp"));
    const p = t.write("hello");
    expect(mode(p)).toBe(0o600);
    expect(readFileSync(p, "utf8")).toBe("hello");
    t.remove(p);
    expect(existsSync(p)).toBe(false);
  });
  it("the settings file is written fresh and read-only each time", () => {
    const dir = hostAgentDir(tmp(), "a-1");
    const p = writeHostSettings(dir, { node: "/n", preHook: "/pre.js", postHook: "/post.js" });
    expect(mode(p)).toBe(0o400);
    const again = writeHostSettings(dir, { node: "/n2", preHook: "/pre.js", postHook: "/post.js" });
    expect(again).toBe(p);
    expect(readFileSync(p, "utf8")).toContain("/n2");
  });
  it("the transcript is the newest .jsonl in the agent's own config", () => {
    const cfg = join(hostAgentDir(tmp(), "a-1"), "config");
    expect(readTranscript(cfg)).toEqual({ path: "", text: "" });
    mkdirSync(join(cfg, "projects", "p"), { recursive: true });
    const old = join(cfg, "projects", "p", "a.jsonl"), neu = join(cfg, "projects", "p", "b.jsonl");
    writeFileSync(old, "old\n"); writeFileSync(neu, "new\n");
    utimesSync(old, new Date(1000), new Date(1000));
    expect(readTranscript(cfg)).toEqual({ path: neu, text: "new\n" });
  });
  it("#195 a linked session reads only its own folder's transcripts, with or without macOS's /private", () => {
    const cfg = join(tmp(), "claude");
    const put = (proj: string, name: string, text: string, at: number) => {
      mkdirSync(join(cfg, "projects", proj), { recursive: true });
      const f = join(cfg, "projects", proj, name); writeFileSync(f, text); utimesSync(f, new Date(at), new Date(at)); return f;
    };
    const mine = put("-private-tmp-site", "a.jsonl", "mine\n", 1000);
    put("-Users-o-other", "b.jsonl", "other\n", 9000);
    expect(readTranscript(cfg).text).toBe("other\n");
    expect(readTranscript(cfg, "/tmp/site")).toEqual({ path: mine, text: "mine\n" });
    expect(readTranscript(cfg, "/private/tmp/site").path).toBe(mine);
    expect(readTranscript(cfg, "/Users/o/none")).toEqual({ path: "", text: "" });
  });
  it("the launch line uses the agent's own config and the tunnel's session key, never a key of the owner's", () => {
    const l = hostLaunch({ claude: "/bin/claude", dir: "/d/host-agents/a-1", settingsPath: "/d/host-agents/a-1/settings.json", baseUrl: "http://127.0.0.1:9/host/a-1", sessionKey: "hk_x" });
    expect(l.command).toEqual(["/bin/claude", "--settings", "/d/host-agents/a-1/settings.json", "--setting-sources", "user", "--strict-mcp-config", "--permission-mode", "dontAsk"]);
    expect(l.env).toMatchObject({ CLAUDE_CONFIG_DIR: "/d/host-agents/a-1/config", ANTHROPIC_BASE_URL: "http://127.0.0.1:9/host/a-1", ANTHROPIC_API_KEY: "hk_x" });
    expect(Object.keys(l.env)).not.toContain("HOME");
  });
  it("QA on 7fd9f653: the agent's .claude.json answers the first-run screens (onboarding, the key, folder trust), keeping other fields", () => {
    const cfg = join(hostAgentDir(tmp(), "a-1"), "config");
    writeFileSync(join(cfg, ".claude.json"), JSON.stringify({ numStartups: 3, projects: { "/other": { x: 1 } } }));
    const key = "orcie-host-" + "ab".repeat(32);
    const p = seedClaudeConfig(cfg, "/Users/o/site", key);
    const c = JSON.parse(readFileSync(p, "utf8"));
    expect(c).toMatchObject({ numStartups: 3, hasCompletedOnboarding: true, customApiKeyResponses: { approved: [key.slice(-20)], rejected: [] } });
    expect(c.projects["/Users/o/site"].hasTrustDialogAccepted).toBe(true);
    expect(c.projects["/other"]).toEqual({ x: 1 });
    expect(mode(p)).toBe(0o600);
    expect(JSON.stringify(c)).not.toContain(key); // only the last 20 characters, as Claude Code keeps them
  });
});
