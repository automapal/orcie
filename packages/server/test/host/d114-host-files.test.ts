// D114 slice 2 (Author: automapal-backend-dev): a host agent's Read, Write and Edit only inside its own folder (lead, 2026-12-14),
// judged by real path; Bash always refused.
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { createHostTurns, hostFileRefusal, hostHookDecide, hostSearchRefusal, HOST_PRE_HOOK, type HostHookDeps } from "../../src/adapters/host-hook.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function setup() {
  const root = mkdtempSync(join(tmpdir(), "d114f-")); dirs.push(root);
  const folder = join(root, "home", "site"), outside = join(root, "home", "secret"), data = join(root, "data");
  for (const d of [folder, outside, data, join(folder, "src")]) mkdirSync(d, { recursive: true });
  writeFileSync(join(folder, "src", "a.ts"), "ok");
  writeFileSync(join(outside, "keys"), "no");
  writeFileSync(join(data, "orcie.db"), "no");
  symlinkSync(outside, join(folder, "out-dir"));
  symlinkSync(join(outside, "keys"), join(folder, "out-file"));
  symlinkSync(data, join(folder, "data-link"));
  symlinkSync(join(root, "nowhere"), join(folder, "dangling"));
  linkSync(join(outside, "keys"), join(folder, "hard"));
  return { folder, outside, data, o: { folder, dataDir: data } };
}

describe("D114 host file tools: inside the agent's folder only", () => {
  it("allows a file in the folder, by relative or absolute path, and a new file in it", () => {
    const { folder, o } = setup();
    expect(hostFileRefusal(join(folder, "src", "a.ts"), o)).toBeUndefined();
    expect(hostFileRefusal("src/a.ts", o)).toBeUndefined();
    expect(hostFileRefusal(join(folder, "new", "deep", "b.ts"), o)).toBeUndefined();
    expect(hostFileRefusal(folder, o)).toBeUndefined();
  });
  it("refuses .., an absolute path outside, a symlinked file or folder out, the data folder, a dangling link and a hard link", () => {
    const { folder, outside, data, o } = setup();
    const out = "files outside this agent's folder are not available to it";
    expect(hostFileRefusal(join(folder, "..", "secret", "keys"), o)).toBe(out);
    expect(hostFileRefusal("../secret/keys", o)).toBe(out);
    expect(hostFileRefusal("src/../../secret/new.txt", o)).toBe(out);
    expect(hostFileRefusal(join(outside, "keys"), o)).toBe(out);
    expect(hostFileRefusal("/etc/passwd", o)).toBe(out);
    expect(hostFileRefusal(join(folder, "out-file"), o)).toBe(out);
    expect(hostFileRefusal(join(folder, "out-dir", "keys"), o)).toBe(out);
    expect(hostFileRefusal(join(folder, "out-dir", "new.txt"), o)).toBe(out); // a new file under a link that leads out
    expect(hostFileRefusal(join(folder, "data-link", "orcie.db"), o)).toBe(out);
    expect(hostFileRefusal(join(data, "orcie.db"), o)).toBe(out);
    expect(hostFileRefusal(join(folder, "dangling"), o)).toBe("the file path leads nowhere");
    expect(hostFileRefusal(join(folder, "hard"), o)).toBe("a file with another name elsewhere (a hard link) is not available");
    for (const bad of ["", 3, undefined, "a\0b"]) expect(hostFileRefusal(bad, o)).toBe("the file path could not be read");
  });
  it("the data folder is refused even when the agent's folder is above it", () => {
    const { folder } = setup();
    const data = join(folder, "orcie-data"); mkdirSync(data);
    expect(hostFileRefusal(join(data, "x"), { folder, dataDir: data })).toBe("Orcie's data folder is not available to agents");
  });
  it("through the decision: Write outside is refused and Write inside allowed in a turn; Bash is always refused", () => {
    const { folder, outside, o } = setup();
    const turns = createHostTurns(); const audited: string[] = [];
    const d: HostHookDeps = { keys: { who: (k) => (k === "k" ? "ag" : undefined) }, turns, files: () => o, enabled: () => true, isHost: () => true, audit: (_a, x) => audited.push(x) };
    const end = turns.begin("ag", () => ({ allow: true }))!;
    expect(hostHookDecide(d, "k", { tool: "Write", input: { file_path: join(folder, "b.ts"), content: "x" } })).toMatchObject({ allow: true });
    expect(hostHookDecide(d, "k", { tool: "Edit", input: { file_path: join(folder, "src", "a.ts") } })).toMatchObject({ allow: true });
    expect(hostHookDecide(d, "k", { tool: "Write", input: { file_path: join(outside, "keys"), content: "x" } })).toMatchObject({ allow: false });
    expect(hostHookDecide(d, "k", { tool: "Read", input: { file_path: join(folder, "out-file") } })).toMatchObject({ allow: false });
    expect(hostHookDecide(d, "k", { tool: "Read", input: {} })).toMatchObject({ allow: false });
    expect(hostHookDecide(d, "k", { tool: "Bash", input: { command: "ls" } })).toMatchObject({ allow: false });
    expect(hostHookDecide(d, "k", { tool: "Glob", input: { pattern: "*" } })).toMatchObject({ allow: false });
    // the turn's own decision still has the last word (D69 lockdown, guests)
    end(); turns.begin("ag", () => ({ allow: false, reason: "held" }));
    expect(hostHookDecide(d, "k", { tool: "Read", input: { file_path: join(folder, "src", "a.ts") } })).toMatchObject({ allow: false, reason: "held" });
    expect(audited.some((x) => x.startsWith("refused Write: files outside"))).toBe(true);
    expect(audited.join(" ")).not.toContain("keys"); // paths are never audited
  });

  const deps = (o: { folder: string; dataDir: string }, x: Partial<HostHookDeps> = {}) => {
    const turns = createHostTurns(); const end = turns.begin("ag", () => ({ allow: true }))!;
    const d: HostHookDeps = { keys: { who: (k) => (k === "k" ? "ag" : undefined) }, turns, files: () => o, enabled: () => true, isHost: () => true, audit: () => undefined, ...x };
    return { d, turns, end, ask: (tool: string, input: unknown) => hostHookDecide(d, "k", { tool, input }) };
  };
  it("writes under .git/ or .claude/ (any depth, any letter case) and to .mcp.json are refused; reading them is not", () => {
    const { folder, o } = setup();
    mkdirSync(join(folder, ".git", "hooks"), { recursive: true }); writeFileSync(join(folder, ".git", "config"), "");
    const { ask } = deps(o);
    for (const [tool, f] of [["Write", ".git/hooks/pre-commit"], ["Edit", ".git/config"], ["Write", ".GIT/hooks/post-checkout"], ["Write", "sub/.git/hooks/x"],
      ["Write", ".claude/settings.json"], ["MultiEdit", "deep/.Claude/settings.local.json"], ["Write", ".mcp.json"], ["Edit", "sub/.MCP.json"], ["Write", ".git"]] as const) {
      expect(ask(tool, { file_path: join(folder, f) }), `${tool} ${f}`).toMatchObject({ allow: false });
    }
    expect(ask("NotebookEdit", { notebook_path: join(folder, ".git", "n.ipynb") })).toMatchObject({ allow: false });
    expect(ask("Read", { file_path: join(folder, ".git", "config") })).toMatchObject({ allow: true });
    expect(ask("Write", { file_path: join(folder, "src", "git.ts") })).toMatchObject({ allow: true });
    expect(ask("NotebookEdit", { notebook_path: join(folder, "n.ipynb") })).toMatchObject({ allow: true });
    expect(ask("MultiEdit", { file_path: join(folder, "..", "secret", "keys") })).toMatchObject({ allow: false });
    expect(ask("NotebookEdit", { file_path: join(folder, "n.ipynb") })).toMatchObject({ allow: false }); // its path is notebook_path
  });
  it("Glob and Grep: inside a clean search folder only, with no pattern leading out", () => {
    const { folder, outside, o } = setup();
    const { ask } = deps(o);
    expect(ask("Glob", { pattern: "*.ts", path: join(folder, "src") })).toMatchObject({ allow: true });
    expect(ask("Grep", { pattern: "ok", path: "src", glob: "*.ts" })).toMatchObject({ allow: true });
    expect(ask("Grep", { pattern: "ok", path: join(folder, "src", "a.ts") })).toMatchObject({ allow: true });
    expect(ask("Glob", { pattern: "**/*" })).toMatchObject({ allow: false, reason: "the search folder holds a link that leads out of this agent's folder" }); // the folder itself has out-dir
    for (const pattern of ["/etc/*", "../secret/*", "src/../../secret/*", "~/x"]) expect(ask("Glob", { pattern, path: join(folder, "src") }), pattern).toMatchObject({ allow: false });
    expect(ask("Grep", { pattern: "x", path: join(folder, "src"), glob: "../**" })).toMatchObject({ allow: false });
    expect(ask("Grep", { pattern: "x", path: outside })).toMatchObject({ allow: false });
    expect(ask("Grep", { pattern: "x", path: join(folder, "out-dir") })).toMatchObject({ allow: false });
    expect(ask("Grep", { pattern: "x", path: join(folder, "hard") })).toMatchObject({ allow: false });
    mkdirSync(join(folder, "h")); linkSync(join(outside, "keys"), join(folder, "h", "k2"));
    expect(ask("Grep", { pattern: "x", path: join(folder, "h") })).toMatchObject({ allow: false, reason: "the search folder holds a file with another name elsewhere (a hard link)" });
    for (let i = 0; i < 3; i++) writeFileSync(join(folder, "src", `f${i}`), "");
    expect(hostSearchRefusal({ pattern: "*", path: join(folder, "src") }, "Glob", o, 3)).toBe("the search folder has more than 3 entries; search a smaller folder");
    expect(hostSearchRefusal({ pattern: "*", path: join(folder, "src") }, "Glob", o, 4)).toBeUndefined();
  });
  it("QA on b3f8d5fd: the switch off, a key that is no host agent's, no decision function, and anything but allow: true refuse", () => {
    const { folder, o } = setup();
    const f = { file_path: join(folder, "src", "a.ts") };
    expect(deps(o).ask("Read", f)).toMatchObject({ allow: true });
    expect(deps(o, { enabled: () => false }).ask("Read", f)).toMatchObject({ allow: false, reason: "host agents are turned off in Settings" });
    expect(deps(o, { isHost: () => false }).ask("Read", f)).toMatchObject({ allow: false, reason: "this agent is not a host agent" });
    const none = deps(o); none.end(); none.turns.begin("ag", undefined);
    expect(none.ask("Read", f)).toMatchObject({ allow: false, reason: "the platform could not decide" });
    for (const odd of [{}, { allow: "yes" }, { allow: 1 }, { allow: undefined }]) {
      const x = deps(o); x.end(); x.turns.begin("ag", () => odd as never);
      expect(x.ask("Read", f), JSON.stringify(odd)).toMatchObject({ allow: false });
    }
    const thrown = deps(o); thrown.end(); thrown.turns.begin("ag", () => { throw new Error("boom"); });
    expect(thrown.ask("Read", f)).toMatchObject({ allow: false });
  });
  it("QA on b3f8d5fd: the hook script allows only on an answer of exactly allow: true", async () => {
    const root = mkdtempSync(join(tmpdir(), "d114hk-")); dirs.push(root);
    const script = join(root, "pre-tool.cjs"); writeFileSync(script, HOST_PRE_HOOK);
    let answer = "{}";
    const srv = createServer((req, res) => { req.resume(); req.on("end", () => { res.writeHead(200, { "content-type": "application/json" }); res.end(answer); }); });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const port = (srv.address() as { port: number }).port;
    const run = () => new Promise<number>((done) => {
      const c = execFile(process.execPath, [script], { env: { ORCIE_HOST_HOOK: `http://127.0.0.1:${port}/host-hook/decide`, ANTHROPIC_API_KEY: "k" } }, (e) => done(e ? (e as { code?: number }).code ?? 1 : 0));
      c.stdin!.end(JSON.stringify({ tool_name: "Read", tool_input: {} }));
    });
    try {
      for (const a of ["{}", '{"allow":"yes"}', '{"allow":1}', '{"allow":false}', "not json", '{"allow":[true]}']) { answer = a; expect(await run(), a).toBe(2); }
      answer = '{"allow":true}'; expect(await run()).toBe(0);
    } finally { srv.close(); }
  });
});
