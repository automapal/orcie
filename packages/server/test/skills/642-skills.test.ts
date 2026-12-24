// #642 slice 1 (b): finding the owner's skills, the read-only snapshot, the Refresh diff, pruning, and the store.
// Author: [automapal-orcie-be-4].
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildSnapshot, diffFiles, readRegular, discoverSkills, pickFiles, PLUGIN_JSON, pruneSnapshots, skillDescription, SKILL_LIMITS, SkillsRefused, snapshotFiles } from "../../src/domain/skills.js";
import { openSqliteSkills } from "../../src/adapters/sqlite-skills.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import { SKILL_REFUSED_CODES, SKILLS_ERROR_CODES } from "@orcie/contract";

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), "orcie-642-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
function put(root: string, files: Record<string, string>) {
  for (const [rel, body] of Object.entries(files)) { const p = join(root, rel); mkdirSync(join(p, ".."), { recursive: true }); writeFileSync(p, body); }
}
const md = (desc: string) => `---\nname: x\ndescription: ${desc}\n---\nBody\n`;
function allFiles(root: string, rel = ""): string[] {
  return readdirSync(join(root, rel), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? allFiles(root, join(rel, e.name)) : [join(rel, e.name)]));
}

describe("#642: finding the owner's skills", () => {
  it("reads ~/.claude/skills, enabled plugins' skills/ only (both installed_plugins shapes), and the owner's folders", () => {
    const cfg = tmp(), proj = tmp();
    put(cfg, { "skills/pdf/SKILL.md": md("Read PDFs"), "skills/notes.txt": "not a skill", "skills/empty/readme": "no SKILL.md" });
    const pa = join(cfg, "plugins", "cache", "m", "alpha", "1"), pb = join(cfg, "plugins", "cache", "m", "beta", "1"), pc = join(cfg, "plugins", "cache", "m", "gamma", "1");
    put(pa, { "skills/deploy/SKILL.md": md('"Deploy it"'), "hooks/hooks.json": "{}", ".mcp.json": "{}", "agents/a.md": "x" });
    put(pb, { "skills/off/SKILL.md": md("disabled") });
    put(pc, { "skills/gam/SKILL.md": md("old shape") });
    put(cfg, { "plugins/installed_plugins.json": JSON.stringify({ version: 2, plugins: { "alpha@m": [{ installPath: pa }], "beta@m": [{ installPath: pb }], "evil@m": [{ installPath: "/etc" }] } }) });
    put(cfg, { "settings.json": JSON.stringify({ enabledPlugins: { "beta@m": false } }) });
    put(proj, { ".claude/skills/review/SKILL.md": md("Review code") });
    const found = discoverSkills({ configDir: cfg, folders: [proj, "relative/path"] });
    expect(found.map((s) => [s.name, s.source.kind, s.description])).toEqual([["pdf", "user", "Read PDFs"], ["deploy", "plugin", "Deploy it"], ["review", "folder", "Review code"]]);
    expect(found[1]!.source).toEqual({ kind: "plugin", plugin: "alpha" });
    // The older shape {"n@m": {installPath}}
    put(cfg, { "plugins/installed_plugins.json": JSON.stringify({ "gamma@m": { installPath: pc } }) });
    expect(discoverSkills({ configDir: cfg }).map((s) => s.name)).toEqual(["pdf", "gam"]);
  });
  it("marks a bad name, a symlinked folder and an over-limit skill as refused, never hides them", () => {
    const cfg = tmp(), elsewhere = tmp();
    put(elsewhere, { "SKILL.md": md("linked") });
    put(cfg, { "skills/Bad_Name/SKILL.md": md("x"), "skills/big/SKILL.md": md("x") });
    for (let i = 0; i < SKILL_LIMITS.filesPerSkill + 1; i++) put(cfg, { [`skills/big/f${i}`]: "x" });
    symlinkSync(elsewhere, join(cfg, "skills", "linked"));
    const by = Object.fromEntries(discoverSkills({ configDir: cfg }).map((s) => [s.name, s.refused]));
    expect(by["Bad_Name"]).toMatch(/lower-case/);
    expect(by["big"]).toMatch(/more than 200 files/);
    expect(by["linked"]).toMatch(/symlink/);
    // [automapal-orcie-be-3] each refusal has a stable code next to the English text.
    const codes = Object.fromEntries(discoverSkills({ configDir: cfg }).map((s) => [s.name, s.refusedCode]));
    expect(codes).toEqual({ Bad_Name: "bad_name", big: "too_many_files", linked: "symlink" });
  });
  it("the description is the frontmatter line, cut and without control characters", () => {
    expect(skillDescription("no frontmatter")).toBe("");
    expect(skillDescription(`---\ndescription: a\u0007b\n---`)).toBe("a b");
    expect(skillDescription(`---\ndescription: ${"y".repeat(400)}\n---`)).toHaveLength(SKILL_LIMITS.descriptionMax);
  });
});

describe("#642: the snapshot", () => {
  it("keeps only regular files of the skill folder, writes Orcie's plugin.json, and is readable by another uid", () => {
    const src = tmp(), data = tmp(), outside = tmp();
    put(src, { "pdf/SKILL.md": md("x"), "pdf/scripts/run.py": "print(1)", "pdf/hooks/hooks.json": "{}" });
    put(outside, { "secret": "s3cret" });
    symlinkSync(join(outside, "secret"), join(src, "pdf", "link"));
    symlinkSync(outside, join(src, "pdf", "linkdir"));
    const snap = buildSnapshot(data, "agent1", [{ name: "pdf", dir: join(src, "pdf") }]);
    expect(snap.dir).toBe(join(data, "skills", "agent1", snap.hash));
    expect(allFiles(snap.dir).sort()).toEqual([".claude-plugin/plugin.json", "skills/pdf/SKILL.md", "skills/pdf/hooks/hooks.json", "skills/pdf/scripts/run.py"]);
    expect(readFileSync(join(snap.dir, ".claude-plugin", "plugin.json"), "utf8")).toBe(PLUGIN_JSON);
    expect(JSON.parse(PLUGIN_JSON).name).toBe("orcie-skills");
    expect(statSync(join(snap.dir, "skills", "pdf", "SKILL.md")).mode & 0o777).toBe(0o644);
    expect(statSync(join(snap.dir, "skills")).mode & 0o777).toBe(0o755);
    expect(snap.files).toBe(3);
  });
  it("the hash is stable for the same files in any pick order and changes with a byte", () => {
    const src = tmp(), data = tmp();
    put(src, { "a/SKILL.md": md("a"), "b/SKILL.md": md("b") });
    const pick = [{ name: "a", dir: join(src, "a") }, { name: "b", dir: join(src, "b") }];
    const one = buildSnapshot(data, "ag", pick), two = buildSnapshot(data, "ag", [...pick].reverse());
    expect(two.hash).toBe(one.hash);
    expect(one.names).toEqual(["a", "b"]);
    put(src, { "b/SKILL.md": md("B") });
    const three = buildSnapshot(data, "ag", pick);
    expect(three.hash).not.toBe(one.hash);
    expect(existsSync(one.dir) && existsSync(three.dir)).toBe(true);
  });
  it("refuses over-limit, badly named, twice-picked, symlinked or SKILL.md-less skills by name, and writes nothing", () => {
    const src = tmp(), data = tmp(), real = tmp();
    put(src, { "ok/SKILL.md": md("ok"), "big/SKILL.md": md("x"), "nomd/readme": "x" });
    writeFileSync(join(src, "big", "blob"), Buffer.alloc(SKILL_LIMITS.bytesPerSkill + 1));
    put(real, { "SKILL.md": md("r") });
    symlinkSync(real, join(src, "ln"));
    const tryPick = (p: Array<{ name: string; dir: string }>) => { try { buildSnapshot(data, "ag", p); return []; } catch (e) { expect(e).toBeInstanceOf(SkillsRefused); return (e as SkillsRefused).refused.map((r) => r.name); } };
    // [automapal-orcie-be-3] the same picks, by code: every code is one the contract lists.
    const codeOf = (p: Array<{ name: string; dir: string }>) => { try { buildSnapshot(data, "ag", p); return []; } catch (e) { const c = (e as SkillsRefused).refused.map((r) => r.code); for (const x of c) expect(SKILL_REFUSED_CODES).toContain(x); return c; } };
    expect(codeOf([{ name: "big", dir: join(src, "big") }])).toEqual(["too_large"]);
    expect(codeOf([{ name: "Bad", dir: join(src, "ok") }])).toEqual(["bad_name"]);
    expect(codeOf([{ name: "ok", dir: join(src, "ok") }, { name: "ok", dir: join(src, "ok") }])).toEqual(["picked_twice"]);
    expect(codeOf([{ name: "ln", dir: join(src, "ln") }])).toEqual(["symlink"]);
    expect(codeOf([{ name: "nomd", dir: join(src, "nomd") }])).toEqual(["no_skill_md"]);
    expect(codeOf([{ name: "gone", dir: join(src, "gone") }])).toEqual(["folder_gone"]);
    expect(codeOf(Array.from({ length: SKILL_LIMITS.skillsPerAgent + 1 }, (_, i) => ({ name: `s${i}`, dir: join(src, "ok") })))).toEqual(["too_many_skills"]);
    expect(tryPick([{ name: "ok", dir: join(src, "ok") }, { name: "big", dir: join(src, "big") }])).toEqual(["big"]);
    expect(tryPick([{ name: "Bad", dir: join(src, "ok") }])).toEqual(["Bad"]);
    expect(tryPick([{ name: "ok", dir: join(src, "ok") }, { name: "ok", dir: join(src, "ok") }])).toEqual(["ok"]);
    expect(tryPick([{ name: "ln", dir: join(src, "ln") }])).toEqual(["ln"]);
    expect(tryPick([{ name: "nomd", dir: join(src, "nomd") }])).toEqual(["nomd"]);
    expect(tryPick(Array.from({ length: SKILL_LIMITS.skillsPerAgent + 1 }, (_, i) => ({ name: `s${i}`, dir: join(src, "ok") })))).toEqual(["*"]);
    expect(existsSync(join(data, "skills"))).toBe(false);
    expect(() => buildSnapshot(data, "../x", [])).toThrow("bad agent id");
  });
  it("reads a file only if it is still regular when opened: a swapped-in symlink or FIFO, or a file past the cap, gives nothing [automapal-orcie-be]", () => {
    const src = tmp(), outside = tmp();
    put(src, { "f": "hello" }); put(outside, { "secret": "s3cret" });
    symlinkSync(join(outside, "secret"), join(src, "link"));
    execFileSync("mkfifo", [join(src, "fifo")]); // a blocking open of a FIFO would hang here
    expect(readRegular(join(src, "f"))?.toString()).toBe("hello");
    expect(readRegular(join(src, "link"))).toBeUndefined();
    expect(readRegular(join(src, "fifo"))).toBeUndefined();
    expect(readRegular(join(src, "f"), 4)).toBeUndefined();
    expect(readRegular(join(src, "gone"))).toBeUndefined();
  });
  it("the Refresh diff lists added, changed and removed files; pruning keeps only the snapshot in use", () => {
    const src = tmp(), data = tmp();
    put(src, { "a/SKILL.md": md("a"), "a/old.txt": "old", "a/same.txt": "same" });
    const pick = [{ name: "a", dir: join(src, "a") }];
    const first = buildSnapshot(data, "ag", pick);
    expect(diffFiles(snapshotFiles(first.dir), pickFiles(pick))).toEqual({ added: [], changed: [], removed: [] });
    rmSync(join(src, "a", "old.txt")); put(src, { "a/SKILL.md": md("A"), "a/new.txt": "new" });
    expect(diffFiles(snapshotFiles(first.dir), pickFiles(pick))).toEqual({ added: ["a/new.txt"], changed: ["a/SKILL.md"], removed: ["a/old.txt"] });
    const second = buildSnapshot(data, "ag", pick);
    mkdirSync(join(data, "skills", "ag", ".tmp-abc")); mkdirSync(join(data, "skills", "ag", "not-a-snapshot"));
    expect(pruneSnapshots(data, "ag", second.hash)).toBe(2);
    expect(readdirSync(join(data, "skills", "ag")).sort()).toEqual([second.hash, "not-a-snapshot"].sort());
    expect(pruneSnapshots(data, "nobody", undefined)).toBe(0);
  });
});

describe("#642: the skills store", () => {
  it("set moves the old hash to prev, keeps an older undeleted prev, clearPrev and remove", () => {
    const data = tmp(), s = openSqliteSkills(data), at = new Date("2026-12-22T10:00:00Z");
    const [h1, h2, h3] = ["1", "2", "3"].map((c) => c.repeat(64));
    expect(s.get("ag")).toBeUndefined();
    expect(s.set("ag", ["pdf"], h1!, at)).toEqual({ names: ["pdf"], folders: [], hash: h1, updatedAt: at.toISOString() });
    expect(s.set("ag", ["pdf", "x"], h2!, at).prevHash).toBe(h1);
    expect(s.set("ag", ["y"], h3!, at).prevHash).toBe(h1);
    expect(s.set("ag", ["y"], h3!, at, ["/home/o/proj"]).folders).toEqual(["/home/o/proj"]);
    s.clearPrev("ag");
    expect(s.get("ag")!.prevHash).toBeUndefined();
    expect(s.set("ag", ["y"], h3!, at).prevHash).toBeUndefined();
    expect(s.remove("ag")).toBe(true); expect(s.remove("ag")).toBe(false);
    s.close();
    const again = openSqliteSkills(data); expect(again.get("ag")).toBeUndefined(); again.close();
  });
});

describe("#642: the owner's picker routes", () => {
  let srv: RunningServer | undefined;
  afterEach(async () => { await srv?.stop(); srv = undefined; });
  async function stack(enroll = true) {
    const dir = tmp(), keyDir = tmp(), cfg = tmp(), proj = tmp();
    put(cfg, { "skills/pdf/SKILL.md": md("Read PDFs"), "skills/pdf/run.py": "print(1)", "skills/Bad_Name/SKILL.md": md("bad") });
    put(proj, { ".claude/skills/review/SKILL.md": md("Review code") });
    const providers = createProviderRegistry(); const fake = new FakeProvider("fake"); providers.register(fake);
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "fake", serverKeyPath: join(keyDir, "server.key"), skillsConfigDir: cfg });
    const { cookie, csrf } = await ownerSession(srv.url, dir, enroll);
    const call = async (method: string, path: string, body?: unknown) => {
      const r = await fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: r.status, body: await r.json() as any };
    };
    const agent = (await call("POST", "/api/agents", { name: "Skilly", providerId: "fake" })).body as { id: string; dmId: string };
    return { dir, cfg, proj, fake, call, agent };
  }

  it("needs the second step passed", async () => {
    const s = await stack(false);
    for (const r of [await s.call("GET", `/api/local/skills?agentId=${s.agent.id}`), await s.call("PUT", `/api/agents/${s.agent.id}/skills`, { names: ["pdf"] })]) {
      expect([r.status, r.body.code]).toEqual([403, "2fa_setup_required"]); // [automapal-orcie-be-3]
    }
  });

  // [automapal-orcie-be-3] #642: every refusal of the skills routes carries a stable code the contract lists, so the UI can
  // show it in the owner's language.
  it("every refusal sends its code, and each code is in SKILLS_ERROR_CODES / SKILL_REFUSED_CODES", async () => {
    const s = await stack();
    const code = async (method: string, path: string, body?: unknown) => {
      const r = await s.call(method, path, body);
      expect(SKILLS_ERROR_CODES).toContain(r.body.code);
      return [r.status, r.body.code];
    };
    expect(await code("GET", `/api/local/skills?agentId=${s.agent.id}&folder=rel`)).toEqual([400, "bad_folder"]);
    expect(await code("GET", "/api/local/skills?agentId=nobody")).toEqual([404, "not_found"]);
    expect(await code("PUT", `/api/agents/${s.agent.id}/skills`, { names: "pdf" })).toEqual([400, "bad_body"]);
    expect(await code("PUT", `/api/agents/${s.agent.id}/skills`, { names: ["pdf"], folders: ["rel"] })).toEqual([400, "bad_folder"]);
    expect(await code("PUT", "/api/agents/nobody/skills", { names: ["pdf"] })).toEqual([404, "not_found"]);
    expect(await code("PUT", `/api/agents/${s.agent.id}/skills`, { names: ["Bad_Name", "nope"] })).toEqual([409, "skills_refused"]);
    const r = await s.call("PUT", `/api/agents/${s.agent.id}/skills`, { names: ["Bad_Name", "nope"] });
    expect(r.body.refused.map((x: any) => [x.name, x.code])).toEqual([["Bad_Name", "bad_name"], ["nope", "not_found"]]);
    const g = (await s.call("GET", `/api/local/skills?agentId=${s.agent.id}`)).body;
    expect(g.skills.map((x: any) => [x.name, x.refusedCode])).toEqual([["Bad_Name", "bad_name"], ["pdf", undefined]]);
  });

  it("lists the owner's skills without their folders, refuses bad bodies, names and folders", async () => {
    const s = await stack();
    const q = `/api/local/skills?agentId=${s.agent.id}&folder=${encodeURIComponent(s.proj)}`;
    const g = await s.call("GET", q);
    expect(g.status).toBe(200);
    expect(g.body.skills.map((x: any) => [x.name, x.source.kind, x.refused === undefined])).toEqual([["Bad_Name", "user", false], ["pdf", "user", true], ["review", "folder", true]]);
    expect(JSON.stringify(g.body)).not.toContain(s.cfg);
    expect(g.body.picked).toEqual([]);
    expect(g.body.folders).toEqual([s.proj]);
    expect((await s.call("GET", `${q}&name=pdf`)).body.diff).toEqual({ added: ["pdf/SKILL.md", "pdf/run.py"], changed: [], removed: [] });
    expect((await s.call("GET", `/api/local/skills?agentId=${s.agent.id}&folder=rel`)).status).toBe(400);
    expect((await s.call("GET", "/api/local/skills?agentId=nobody")).status).toBe(404);
    for (const bad of [{}, { names: "pdf" }, { names: [1] }, { names: ["pdf"], extra: 1 }, { names: ["pdf"], folders: ["rel"] }]) {
      expect((await s.call("PUT", `/api/agents/${s.agent.id}/skills`, bad)).status).toBe(400);
    }
    expect((await s.call("PUT", "/api/agents/nobody/skills", { names: ["pdf"] })).status).toBe(404);
    const r = await s.call("PUT", `/api/agents/${s.agent.id}/skills`, { names: ["pdf", "Bad_Name", "nope"] });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe("skills_refused");
    expect(r.body.refused.map((x: any) => [x.name, x.reason])).toEqual([["Bad_Name", expect.stringMatching(/lower-case/)], ["nope", "not found"]]);
    expect(existsSync(join(s.dir, "skills", s.agent.id))).toBe(false);
  });

  it("a pick makes a snapshot, audited; the agent's turns carry the names; Refresh shows the diff; none removes it; lay-off deletes it", async () => {
    const s = await stack();
    const r = await s.call("PUT", `/api/agents/${s.agent.id}/skills`, { names: ["review", "pdf"], folders: [s.proj] });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ names: ["pdf", "review"], folders: [s.proj], files: 3 });
    const snap = join(s.dir, "skills", s.agent.id, r.body.hash);
    expect(existsSync(join(snap, "skills", "pdf", "SKILL.md")) && existsSync(join(snap, "skills", "review", "SKILL.md"))).toBe(true);
    const audits = async () => (await s.call("GET", "/api/audit?kind=skills.snapshot")).body.entries as Array<{ detail: string; agentId?: string }>;
    expect((await audits()).map((e) => e.detail)).toEqual([`${r.body.hash.slice(0, 12)}, 2 skills, 3 files`]);
    // the same pick again: no new audit
    expect((await s.call("PUT", `/api/agents/${s.agent.id}/skills`, { names: ["pdf", "review"], folders: [s.proj] })).body.hash).toBe(r.body.hash);
    expect(await audits()).toHaveLength(1);
    // the stored folders and pick come back
    put(s.cfg, { "skills/pdf/SKILL.md": md("Read PDFs v2") });
    const g = (await s.call("GET", `/api/local/skills?agentId=${s.agent.id}`)).body;
    expect(g).toMatchObject({ picked: ["pdf", "review"], folders: [s.proj], hash: r.body.hash, diff: { added: [], changed: ["pdf/SKILL.md"], removed: [] } });
    // a turn carries the picked names
    s.fake.script([{ text: "ok" }]);
    expect((await s.call("POST", `/api/conversations/${s.agent.dmId}/messages`, { text: "hi", clientMessageId: "m-642" })).status).toBe(201);
    await srv!.idle();
    expect(s.fake.turns.at(-1)!.skills).toEqual(["pdf", "review"]);
    // a new pick: the old snapshot is pruned (no containers here, so at once)
    const r2 = await s.call("PUT", `/api/agents/${s.agent.id}/skills`, { names: ["pdf"] });
    expect(r2.body.hash).not.toBe(r.body.hash);
    expect(readdirSync(join(s.dir, "skills", s.agent.id))).toEqual([r2.body.hash]);
    // none: removed, audited, the snapshot gone
    expect((await s.call("PUT", `/api/agents/${s.agent.id}/skills`, { names: [] })).body).toEqual({ names: [], folders: [], files: 0 });
    expect((await audits())[0]!.detail).toBe("removed");
    expect(readdirSync(join(s.dir, "skills", s.agent.id))).toEqual([]);
    // lay-off deletes the agent's skills folder
    await s.call("PUT", `/api/agents/${s.agent.id}/skills`, { names: ["pdf"] });
    expect((await s.call("POST", `/api/agents/${s.agent.id}/layoff`, { confirm: "Skilly" })).status).toBeLessThan(300);
    expect(existsSync(join(s.dir, "skills", s.agent.id))).toBe(false);
  });
});
