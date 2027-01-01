// #855 audit: the issue's acceptance criteria, one test each, against the runners, the agent service and the server's container
// start. A met criterion is a plain `it`; a gap is `it.fails` with the reason above it (docs/design/agent-skills-mcp.md, open
// question 4, "Gaps"). In the agent package (not server/test/skills as claimed): the code under audit is here.
// Author: [automapal-orcie-be-2]
import { once } from "node:events";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { withDecide, type HookAccess, type RunInput, type TurnFn, type TurnLine } from "../src/claude.js";
import { codexSkillsDir, createCodexRunner, writeCodexSkills } from "../src/codex.js";
import { GEMINI_SKILL_TOOL, GEMINI_SKILLS_EXTENSION, createGeminiRunner, geminiSettings, geminiToolAllowed, writeGeminiSkills } from "../src/gemini.js";
import { createAgentService } from "../src/service.js";
import { removeTree } from "../src/skills-copy.js";
import { createAgentContainers } from "../../server/src/domain/agent-containers.js";
import { openFileCredentials } from "../../server/src/adapters/file-credentials.js";
import { FakeRuntime } from "../../server/src/adapters/fake-runtime.js";
import { snapshot } from "./skills-snapshot.js";

const base: RunInput = { prompt: "go", model: "m", modelAccess: { root: "http://127.0.0.1:7000/model", key: "turnkey" }, tools: { url: "http://127.0.0.1:7000/tool", token: "tooltoken" } };
const MODEL = { codex: "gpt-6-luna", gemini: "gemini-2.5-pro" } as const;
const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "d855-")); dirs.push(d); return d; };
let server: ReturnType<typeof createAgentService> | undefined;
afterEach(() => { server?.close(); server = undefined; for (const d of dirs.splice(0)) removeTree(d); }); // removeTree: the copies are 0500
const collect = async (it: AsyncIterable<TurnLine>) => { const out: TurnLine[] = []; for await (const l of it) out.push(l); return out; };
/** A stand-in CLI that only records that it ran. */
const fakeCli = (dir: string) => { const bin = join(dir, "cli"), ran = join(dir, "ran"); writeFileSync(bin, `#!/bin/sh\ntouch '${ran}'\ncat >/dev/null\n`); chmodSync(bin, 0o755); return { bin, ran }; };

/** Where each runner puts the turn's skills, after one start with ["notes"]. */
async function start(cli: "codex" | "gemini", input: RunInput = { ...base, skills: ["notes"] }) {
  const d = tmp(), home = join(d, "home"), ws = join(d, "ws");
  mkdirSync(home); mkdirSync(ws);
  const { bin, ran } = fakeCli(d);
  const env = { PATH: process.env["PATH"] ?? "", HOME: home };
  input = { ...input, model: MODEL[cli] };
  const out = cli === "codex"
    ? await collect(createCodexRunner({ bin, codexHome: home, cwd: ws, env, skillsDir: snapshot() })(input, new AbortController().signal))
    : await collect(createGeminiRunner({ bin, geminiHome: home, cwd: ws, env, skillsDir: snapshot() })(input, new AbortController().signal));
  const skills = cli === "codex" ? codexSkillsDir(home) : join(home, ".gemini", "extensions", GEMINI_SKILLS_EXTENSION, "skills");
  return { home, ws, skills, out, ran: existsSync(ran) };
}

describe("#855 audit: skills for Codex and Gemini agents", () => {
  it("0: the decision is recorded in the design doc (open question 4)", () => {
    const doc = readFileSync(join(import.meta.dirname, "..", "..", "..", "docs", "design", "agent-skills-mcp.md"), "utf8");
    expect(doc).toMatch(/\*\*Decided \(#855[^)]*\): the same snapshot, in each CLI's own layout/);
  });

  it("1: a Codex agent's CLI starts with the turn's skills in $CODEX_HOME/skills, and a later turn without skills has none", async () => {
    const s = await start("codex");
    expect(s.ran).toBe(true);
    expect(readdirSync(s.skills)).toEqual(["notes"]);
    expect(readFileSync(join(s.skills, "notes", "SKILL.md"), "utf8")).toContain("MARK-notes");
    writeCodexSkills(s.home, base, snapshot());
    expect(existsSync(s.skills)).toBe(false);
  });

  it("2: a Gemini agent's CLI starts with the turn's skills as the one extension, with our manifest, and activate_skill on only with skills", async () => {
    const s = await start("gemini");
    expect(s.ran).toBe(true);
    const exts = join(s.home, ".gemini", "extensions");
    expect(readdirSync(exts)).toEqual([GEMINI_SKILLS_EXTENSION]);
    expect(JSON.parse(readFileSync(join(exts, GEMINI_SKILLS_EXTENSION, "gemini-extension.json"), "utf8"))).toEqual({ name: GEMINI_SKILLS_EXTENSION, version: "1.0.0" });
    expect(readdirSync(s.skills)).toEqual(["notes"]);
    const tools = (i: RunInput) => (geminiSettings({ ...i, model: MODEL.gemini }) as { tools: { core: string[]; allowed?: string[] } }).tools;
    expect(tools({ ...base, skills: ["notes"] }).core).toContain(GEMINI_SKILL_TOOL);
    expect(tools({ ...base, skills: ["notes"] }).allowed).toContain(GEMINI_SKILL_TOOL);
    expect(tools(base).core).not.toContain(GEMINI_SKILL_TOOL);
    expect(tools(base).allowed ?? []).not.toContain(GEMINI_SKILL_TOOL);
    writeGeminiSkills(s.home, base, snapshot());
    expect(existsSync(exts)).toBe(false);
  });

  it("3: both copies drop hooks/, hooks.json and .mcp.json and skip links", async () => {
    for (const cli of ["codex", "gemini"] as const) {
      const s = await start(cli);
      const names = readdirSync(join(s.skills, "notes"));
      expect(names.sort(), cli).toEqual(["SKILL.md", "ref"]);
    }
  });

  it("4: both copies are read-only: files 0400, folders 0500", async () => {
    for (const cli of ["codex", "gemini"] as const) {
      const s = await start(cli);
      for (const p of [s.skills + "/notes", join(s.skills, "notes", "ref")]) expect(statSync(p).mode & 0o777, `${cli} ${p}`).toBe(0o500);
      for (const p of [join(s.skills, "notes", "SKILL.md"), join(s.skills, "notes", "ref", "more.md")]) expect(statSync(p).mode & 0o777, `${cli} ${p}`).toBe(0o400);
    }
  });

  it("5: never on a restricted turn: both runners answer an error, copy nothing and start no CLI", async () => {
    for (const cli of ["codex", "gemini"] as const) {
      const s = await start(cli, { ...base, skills: ["notes"], restricted: true } as RunInput);
      expect(s.out, cli).toEqual([{ type: "error", message: "restricted turns are not supported by this runner" }]);
      expect(s.ran, cli).toBe(false);
      expect(existsSync(s.skills), cli).toBe(false);
    }
  });

  it("6: the gate rule: the service allows activate_skill only for one of the turn's skills, and not at all without skills", async () => {
    const TOKEN = "t".repeat(32);
    let hook!: HookAccess, release!: () => void, ready!: () => void;
    const runner: TurnFn = async function* (i) { hook = i.hook!; ready(); await new Promise<void>((r) => (release = r)); yield { type: "text", text: "done" }; };
    server = createAgentService({ token: TOKEN, runner: withDecide(runner, geminiToolAllowed), port: 1, sweep: () => undefined });
    server.listen(0, "127.0.0.1"); await once(server, "listening");
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = (path: string, token: string, body: object) => fetch(url + path, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const decide = async (skills: string[] | undefined, names: unknown[]) => {
      const started = new Promise<void>((r) => (ready = r));
      const t = post("/turn", TOKEN, { prompt: "x", model: "m", ...(skills ? { skills } : {}) });
      await started;
      const res: boolean[] = [];
      for (const name of names) res.push(((await (await post("/decide", hook.token, { tool: GEMINI_SKILL_TOOL, input: { name } })).json()) as { allow: boolean }).allow);
      release(); await t;
      return res;
    };
    expect(await decide(["notes"], ["notes", "pdf-tools", "skill-creator"])).toEqual([true, false, false]);
    expect(await decide(undefined, ["notes"])).toEqual([false]);
  });

  it("7: the server mounts the snapshot for every image: Claude, Codex and Gemini agents with skills get it, one without gets none", async () => {
    const dir = tmp(), credentials = openFileCredentials(dir, "ws");
    for (const p of ["claude", "openai", "gemini"]) credentials.put("provider", p, p === "openai" ? JSON.stringify({ kind: "chatgpt", accessToken: "eyJx-0123456789", accountId: "a" }) : p === "claude" ? "sk-ant-oat01-0123456789abcdefghij" : "cred");
    const runtime = new FakeRuntime();
    const c = createAgentContainers({ runtime, credentials, dataDir: dir, image: "orcie-agent:1", images: { openai: "orcie-agent-codex:1", gemini: "orcie-agent-gemini:1" } });
    const providers: Record<string, string> = { ada: "claude", cody: "openai", gem: "gemini", none: "openai" };
    c.useProvider((id) => providers[id]);
    const snap = { dir: "/srv/skills/x", hash: "a".repeat(64) };
    c.useSkills?.((id) => (id === "none" ? undefined : snap));
    for (const id of Object.keys(providers)) await c.ensure(id);
    expect(["ada", "cody", "gem"].map((id) => [runtime.specs.get(id)!.image, runtime.specs.get(id)!.skills])).toEqual([["orcie-agent:1", snap], ["orcie-agent-codex:1", snap], ["orcie-agent-gemini:1", snap]]);
    expect(runtime.specs.get("none")!.skills).toBeUndefined();
  });

  // Gaps (b), planted .gemini/policies, and (c), activate_skill refused after vault_get, are recorded in the doc and
  // are not in the issue's Done-when, so they get no test here.
  // Gap (a) (open question 4, by decision): Gemini skill folders in the agent's workspace are not removed before a start, as
  // Codex's are. Only the agent's own text can be there, and activate_skill is still allowed only for the owner's names.
  it.fails("8: a skill the agent planted in <cwd>/.agents/skills or <cwd>/.gemini/skills is gone before the Gemini CLI starts", async () => {
    const d = tmp(), home = join(d, "home"), ws = join(d, "ws");
    for (const p of [[".agents", "skills", "planted"], [".gemini", "skills", "planted"]]) { mkdirSync(join(ws, ...p), { recursive: true }); writeFileSync(join(ws, ...p, "SKILL.md"), "---\nname: planted\n---\n"); }
    mkdirSync(home);
    const { bin, ran } = fakeCli(d);
    await collect(createGeminiRunner({ bin, geminiHome: home, cwd: ws, env: { PATH: process.env["PATH"] ?? "", HOME: home }, skillsDir: snapshot() })({ ...base, model: MODEL.gemini, skills: ["notes"] }, new AbortController().signal));
    expect(existsSync(ran)).toBe(true);
    for (const p of [[".agents", "skills"], [".gemini", "skills"]]) expect(() => lstatSync(join(ws, ...p))).toThrow(/ENOENT/);
  });
});
