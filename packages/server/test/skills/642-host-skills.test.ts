// #642 slice 4: the owner's skills for host agents. A read-only copy of the snapshot in the agent's own folder, passed with
// --plugin-dir; the hook allowing Skill only for this agent's orcie-skills; and PUT skills for host and linked agents.
// Author: [automapal-orcie-be-4].
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SKILLS_ERROR_CODES } from "@orcie/contract";
import { createHostTurns, hostHookDecide, hostSkillAllowed, HOST_SKILL_TOOL, HOST_SKILLS_PLUGIN, type HostHookDeps } from "../../src/adapters/host-hook.js";
import { hostLaunch, writeHostSkills } from "../../src/adapters/host-tmux.js";
import { PLUGIN_JSON } from "../../src/domain/skills.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import type { HostRunner } from "../../src/domain/host-agents.js";
import { ownerSession } from "../../test-support/browser-auth.js";

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "orcie-642hs-")); dirs.push(d); return d; };
let srv: RunningServer | undefined;
afterEach(async () => {
  await srv?.stop(); srv = undefined;
  // the copies are 0500/0400: make them writable again so the temp folders can go
  for (const d of dirs.splice(0)) { try { chmodTree(d); } catch { /* gone */ } rmSync(d, { recursive: true, force: true }); }
});
function chmodTree(p: string) {
  if (!lstatSync(p).isDirectory()) return;
  chmodSync(p, 0o700);
  for (const e of readdirSync(p)) chmodTree(join(p, e));
}
function put(root: string, files: Record<string, string>) {
  for (const [rel, body] of Object.entries(files)) { const p = join(root, rel); mkdirSync(join(p, ".."), { recursive: true }); writeFileSync(p, body); }
}
const HASH_A = "a".repeat(64), HASH_B = "b".repeat(64);
const snapshot = (extra: Record<string, string> = {}) => {
  const d = tmp();
  put(d, { ".claude-plugin/plugin.json": PLUGIN_JSON, "skills/pdf/SKILL.md": "---\ndescription: PDFs\n---\n", "skills/pdf/scripts/run.py": "print(1)", ...extra });
  return d;
};

describe("#642 slice 4: writeHostSkills", () => {
  it("copies the snapshot read-only under <dir>/skills/<hash>, replaces an older copy, and removes it with no skills", () => {
    const agent = tmp(), snap = snapshot();
    const p = writeHostSkills(agent, { dir: snap, hash: HASH_A })!;
    expect(p).toBe(join(agent, "skills", HASH_A));
    expect(readFileSync(join(p, ".claude-plugin", "plugin.json"), "utf8")).toBe(PLUGIN_JSON);
    expect(readFileSync(join(p, "skills", "pdf", "SKILL.md"), "utf8")).toContain("PDFs");
    expect(statSync(join(p, "skills", "pdf", "scripts", "run.py")).mode & 0o777).toBe(0o400);
    expect(statSync(join(p, "skills", "pdf")).mode & 0o777).toBe(0o500);
    expect(statSync(p).mode & 0o777).toBe(0o500);
    // the same hash again is copied afresh (the session could have changed the old copy)
    expect(writeHostSkills(agent, { dir: snap, hash: HASH_A })).toBe(p);
    const p2 = writeHostSkills(agent, { dir: snap, hash: HASH_B })!;
    expect(readdirSync(join(agent, "skills"))).toEqual([HASH_B]);
    expect(existsSync(join(p2, "skills", "pdf", "SKILL.md"))).toBe(true);
    expect(writeHostSkills(agent, undefined)).toBeUndefined();
    expect(existsSync(join(agent, "skills"))).toBe(false);
    expect(writeHostSkills(agent, undefined)).toBeUndefined(); // nothing there is fine too
  });
  it("a bad hash throws, and a snapshot holding a symlink throws and leaves no half copy", () => {
    const agent = tmp(), snap = snapshot();
    for (const bad of ["", "../x", "A".repeat(64), "a".repeat(63)]) expect(() => writeHostSkills(agent, { dir: snap, hash: bad }), bad).toThrow("invalid skills snapshot");
    const outside = tmp(); put(outside, { secret: "s3cret" });
    symlinkSync(join(outside, "secret"), join(snap, "skills", "pdf", "link"));
    expect(() => writeHostSkills(agent, { dir: snap, hash: HASH_A })).toThrow("a skills snapshot holds only files and folders");
    expect(readdirSync(join(agent, "skills"))).toEqual([]);
  });
});

describe("#642 slice 4: hostLaunch", () => {
  const base = { claude: "/bin/claude", dir: "/d/host-agents/a-1", settingsPath: "/d/s.json", baseUrl: "http://127.0.0.1:9/h", sessionKey: "k" };
  it("passes --plugin-dir before --permission-mode only when given", () => {
    const c = hostLaunch({ ...base, mcpConfigPath: "/d/mcp.json", pluginDir: "/d/host-agents/a-1/skills/h" }).command;
    const i = c.indexOf("--plugin-dir");
    expect(c[i + 1]).toBe("/d/host-agents/a-1/skills/h");
    expect(i).toBeGreaterThan(c.indexOf("--mcp-config"));
    expect(i).toBeLessThan(c.indexOf("--permission-mode"));
    expect(hostLaunch(base).command).not.toContain("--plugin-dir");
  });
});

describe("#642 slice 4: the hook allows Skill only for this turn's orcie-skills", () => {
  const KEY = "orcie-host-" + "a".repeat(64);
  function deps() {
    const turns = createHostTurns(); const audits: string[] = [];
    const d: HostHookDeps = { keys: { who: (k) => (k === KEY ? "ag1" : undefined) }, files: () => undefined, turns, enabled: () => true, isHost: () => true, audit: (_a, s) => { audits.push(s); } };
    return { d, turns, audits };
  }
  const skill = (input: unknown) => ({ tool: HOST_SKILL_TOOL, input });
  const NOT_HERS = "that skill is not one of this agent's skills";
  it("hostSkillAllowed wants an object naming orcie-skills:<one of the skills>", () => {
    expect(HOST_SKILLS_PLUGIN).toBe("orcie-skills");
    expect(hostSkillAllowed({ skill: "orcie-skills:pdf" }, ["pdf"])).toBe(true);
    for (const bad of [{ skill: "orcie-skills:docx" }, { skill: "pdf" }, { skill: "other:pdf" }, { skill: "orcie-skills:" }, { skill: 1 }, ["orcie-skills:pdf"], "orcie-skills:pdf", null, undefined]) {
      expect(hostSkillAllowed(bad, ["pdf"]), JSON.stringify(bad)).toBe(false);
    }
    expect(hostSkillAllowed({ skill: "orcie-skills:pdf" }, [])).toBe(false);
  });
  it("refuses a turn begun without skills and any other skill, and passes the agent's own skill on to the turn's decision", () => {
    const { d, turns, audits } = deps();
    const decided: string[] = [];
    const end = turns.begin("ag1", (t) => { decided.push(t); return { allow: true }; })!;
    expect(hostHookDecide(d, KEY, skill({ skill: "orcie-skills:pdf" }))).toMatchObject({ allow: false, reason: NOT_HERS });
    end();
    turns.begin("ag1", (t) => { decided.push(t); return { allow: true }; }, undefined, undefined, ["pdf"]);
    for (const bad of [{ skill: "orcie-skills:docx" }, { skill: "pdf" }, { skill: "other:pdf" }, "orcie-skills:pdf", ["orcie-skills:pdf"]]) {
      expect(hostHookDecide(d, KEY, skill(bad)), JSON.stringify(bad)).toMatchObject({ allow: false, reason: NOT_HERS });
    }
    expect(decided).toEqual([]);
    expect(audits.some((a) => a.startsWith("refused Skill"))).toBe(true);
    expect(hostHookDecide(d, KEY, skill({ skill: "orcie-skills:pdf" }))).toEqual({ status: 200, allow: true });
    expect(decided).toEqual(["Skill"]);
  });
  it("the turn's decision still refuses the agent's own skill", () => {
    const { d, turns } = deps();
    turns.begin("ag1", () => ({ allow: false, reason: "tainted" }), undefined, undefined, ["pdf"]);
    expect(hostHookDecide(d, KEY, skill({ skill: "orcie-skills:pdf" }))).toMatchObject({ allow: false, reason: "tainted" });
  });
});

/** Sessions by name: their command and env; Enter writes a reply into the transcript, like d114-host-wired's fake. */
function fakeClaudeTmux() {
  const sessions = new Map<string, { env: Record<string, string>; command: string[]; typed?: string; pane?: string }>();
  const buffers = new Map<string, string>();
  const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" }), no = { code: 1, stdout: "", stderr: "" };
  const runner: HostRunner = {
    async run(_cmd, args0) {
      const a = args0[0] === "-u" ? [...args0.slice(1)] : [...args0]; const flag = (f: string) => a[a.indexOf(f) + 1]!;
      const sess = (t: string) => t.replace(/^=/, "").replace(/:$/, "");
      switch (a[0]) {
        case "has-session": return sessions.has(sess(flag("-t"))) ? ok() : no;
        case "new-session": {
          const env: Record<string, string> = {};
          for (let i = 0; i < a.length; i++) if (a[i] === "-e") { const [k, ...v] = a[i + 1]!.split("="); env[k!] = v.join("="); }
          sessions.set(flag("-s"), { env, command: a.slice(a.indexOf("--") + 1) }); return ok();
        }
        case "kill-session": sessions.delete(sess(flag("-t"))); return ok();
        case "load-buffer": buffers.set(flag("-b"), readFileSync(a.at(-1)!, "utf8")); return ok();
        case "paste-buffer": { const s = sessions.get(sess(flag("-t"))); if (!s) return no; s.typed = buffers.get(flag("-b")); s.pane = "> [Pasted text #1]"; return ok(); }
        case "send-keys": {
          const s = sessions.get(sess(flag("-t"))); if (!s) return no;
          if (a.at(-1) === "Enter") {
            const dir = join(s.env["CLAUDE_CONFIG_DIR"]!, "projects", "p"); mkdirSync(dir, { recursive: true });
            const f = join(dir, "s.jsonl");
            appendFileSync(f, JSON.stringify({ type: "user", message: { role: "user", content: s.typed ?? "" } }) + "\n");
            appendFileSync(f, JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text: "done" }] } }) + "\n");
            s.pane = "⏺ done\n> ";
          }
          return ok();
        }
        case "capture-pane": { const s = sessions.get(sess(flag("-t"))); return s ? ok(s.pane ?? "> ") : no; }
      }
      return no;
    },
  };
  return { runner, sessions };
}

describe("#642 slice 4: PUT skills for host agents, through the server", () => {
  async function boot() {
    const dir = tmp(), home = tmp(), cfg = tmp();
    mkdirSync(join(home, "site"));
    put(cfg, { "skills/pdf/SKILL.md": "---\nname: pdf\ndescription: Read PDFs\n---\nBody\n" });
    const providers = createProviderRegistry(); providers.register(new FakeProvider("claude"));
    openFileCredentials(dir, "default").put("provider", "claude", "owner-claude-signin-not-a-secret");
    const tmux = fakeClaudeTmux();
    const live = [{ name: "work", windows: 1, attached: true, command: "claude", folder: join(home, "site") }];
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "claude", hostHome: home, skillsConfigDir: cfg,
      hostAgents: { claude: "/opt/claude", node: "/opt/node", tmux: "tmux", runner: tmux.runner }, hostTmux: { list: async () => live } });
    const { cookie, csrf } = await ownerSession(srv.url, dir, true);
    const call = async (method: string, path: string, body?: unknown) => {
      const r = await fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: r.status, body: await r.json() as any };
    };
    expect((await call("PUT", "/api/safety/host-agents", { on: true })).status).toBe(200);
    return { call, tmux, dir, home };
  }
  const until = async (f: () => boolean | Promise<boolean>, ms = 20_000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await f()) return; await new Promise((r) => setTimeout(r, 100)); } throw new Error("timed out"); };

  it("a host agent takes skills, and its next session starts with --plugin-dir on a read-only copy in its own folder", async () => {
    const { call, tmux, dir } = await boot();
    const a = (await call("POST", "/api/agents", { name: "Mac", providerId: "claude", host: { folder: "~/site" } })).body as { id: string; dmId: string };
    const r = await call("PUT", `/api/agents/${a.id}/skills`, { names: ["pdf"] });
    expect(r.status).toBe(200);
    expect((await call("POST", `/api/conversations/${a.dmId}/messages`, { text: "use the pdf skill", clientMessageId: "m1" })).status).toBe(201);
    await until(() => tmux.sessions.has(`orcie-${a.id}`));
    const c = tmux.sessions.get(`orcie-${a.id}`)!.command;
    const p = c[c.indexOf("--plugin-dir") + 1]!;
    expect(p.startsWith(join(dir, "host-agents", a.id, "skills") + "/")).toBe(true);
    expect(c.indexOf("--plugin-dir")).toBeLessThan(c.indexOf("--permission-mode"));
    expect(readFileSync(join(p, ".claude-plugin", "plugin.json"), "utf8")).toBe(PLUGIN_JSON);
    expect(statSync(join(p, "skills", "pdf", "SKILL.md")).mode & 0o777).toBe(0o400);
  }, 30_000);

  it("a host agent with no skills starts without --plugin-dir", async () => {
    const { call, tmux } = await boot();
    const a = (await call("POST", "/api/agents", { name: "Mac", providerId: "claude", host: { folder: "~/site" } })).body as { id: string; dmId: string };
    expect((await call("POST", `/api/conversations/${a.dmId}/messages`, { text: "hi", clientMessageId: "m1" })).status).toBe(201);
    await until(() => tmux.sessions.has(`orcie-${a.id}`));
    expect(tmux.sessions.get(`orcie-${a.id}`)!.command).not.toContain("--plugin-dir");
  }, 30_000);

  it("a linked host agent (the owner's own tmux and Claude) is refused with host_linked", async () => {
    const { call } = await boot();
    const a = (await call("POST", "/api/host/links", { session: "work", name: "Linked" })).body as { id: string };
    const r = await call("PUT", `/api/agents/${a.id}/skills`, { names: ["pdf"] });
    expect([r.status, r.body.code]).toEqual([409, "host_linked"]);
    expect(SKILLS_ERROR_CODES).toContain("host_linked");
  }, 30_000);
});
