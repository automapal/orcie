// #1717 acceptance audit [automapal-orcie-be-3]: HR's frame has a generated "What Orcie can do now" section, refreshed every
// release, as built by PR #1733. One test per point of the issue's proposal and acceptance; the gap is an it.fails, so closing
// it turns the test red until it becomes a plain it.
// Gaps: none. 7 was met by Q96 [automapal-orcie-fe-2]: the generator also reads "the user-facing parts of docs/design/*"
// (proposal 2), a design doc's line being optional, so sign-in plugins (#1632) and signed-in devices (#1660) are on HR's list.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { ownerSession } from "../../test-support/browser-auth.js";
import { EMPTY_PROFILE, normalFrame, platformRules, profileFrame, restrictedFrame, roleFrame } from "../../src/domain/profile.js";
import { CAPABILITIES_SECTION as S } from "../../src/domain/capabilities.generated.js";

const repo = join(import.meta.dirname, "../../../..");
const src = (p: string) => readFileSync(join(repo, p), "utf8");
const GEN = join(repo, "tools/gen-capabilities.mjs");
type Gen = { capabilitiesSection: (dir?: string, designDir?: string) => string; renderModule: (t: string) => string; MAX_CHARS: number };
const gen = () => import(GEN) as Promise<Gen>;
const items = S.split("\n").filter((l) => l.startsWith("- "));
const english = readdirSync(join(repo, "docs/guide")).filter((f) => f.endsWith(".md") && !/\.[a-z]{2}(-[A-Z]{2})?\.md$/.test(f)).sort();
const profile = { ...EMPTY_PROFILE, role: "Writer", instructions: "Write." };

let dirs: string[] = []; let srv: RunningServer | undefined;
// realpath [automapal-orcie-be-3]: macOS tmp is a /var symlink to /private/var; the copied script compares its real import.meta path with argv[1]
const tmp = (p: string) => { const d = realpathSync(mkdtempSync(join(tmpdir(), p))); dirs.push(d); return d; };
afterEach(async () => { await srv?.stop(); srv = undefined; for (const d of dirs) rmSync(d, { recursive: true, force: true }); dirs = []; });

describe("#1717 audit: HR's generated capabilities section", () => {
  it("1. HR's frame has the section right after the platform rules, and the turn builder picks it by the agent's role", () => {
    expect(S.startsWith("What Orcie can do now")).toBe(true);
    expect(normalFrame("HR", "hr", profile, undefined, ["a note"])).toBe(`${profileFrame("HR", profile)}\n\n${platformRules("HR")}\n\n${S}\n\na note`);
    expect(src("packages/server/src/domain/conversation-router.ts")).toMatch(/normalFrame\(agent\.name, agent\.role, /);
  });

  it("2. the list is generated from the guide docs: one item per English guide doc, each with what it does and what turns it on", async () => {
    const g = await gen();
    expect(src("packages/server/src/domain/capabilities.generated.ts")).toBe(g.renderModule(g.capabilitiesSection()));
    // Q96 [automapal-orcie-fe-2]: the guide docs come first, one each; design docs with a line follow them.
    const guideItems = items.filter((l) => l.includes("(docs/guide/"));
    expect(items.slice(0, guideItems.length)).toEqual(guideItems);
    expect(guideItems.map((l) => /\(docs\/guide\/([a-z0-9-]+\.md)\)$/.exec(l)?.[1])).toEqual(english);
    for (const l of items) expect(l).toMatch(/^- [^.].+\. Turn on: .+\. \(docs\/(guide|design)\/[a-z0-9-]+\.md\)$/);
    // The issue's other examples are there: plugins, chat channels, permissions. Q201 [automapal-orcie-be]: D3667 replaced
    // policies with two roles and retired per-agent sharing (whose line named agents you run yourself), so the roles line is checked.
    expect(S).toMatch(/Settings → Plugins/); expect(S).toMatch(/chat app/); expect(S).toMatch(/one of two roles, owner/);
  });

  it("3. the release build regenerates it: the server's build runs the generator before tsc, and the release binaries need that build", () => {
    expect(JSON.parse(src("packages/server/package.json")).scripts.build).toBe("node ../../tools/gen-capabilities.mjs && tsc -p tsconfig.build.json");
    expect(JSON.parse(src("package.json")).scripts.build).toMatch(/npm run build --workspaces/);
    expect(src("tools/build-sea.sh")).toMatch(/\[ -f "\$dist\/main\.js" \] \|\| fail/);
  });

  it("4. a guide doc with no entry fails, and so does a stale committed list, in CI", async () => {
    const g = await gen();
    const d = tmp("orcie-d1717g-");
    writeFileSync(join(d, "a.md"), "<!-- hr-capability: Does A; Settings → A -->\n"); writeFileSync(join(d, "b.md"), "# B, no line\n");
    expect(() => g.capabilitiesSection(d)).toThrow(/without .*: b\.md$/);
    // A copy of the repo's generator, guide docs and generated file: --check passes, then fails once a doc's line changes.
    const root = tmp("orcie-d1717r-");
    for (const p of ["tools/gen-capabilities.mjs", "docs/guide", "docs/design", "packages/server/src/domain/capabilities.generated.ts"]) {
      mkdirSync(join(root, p, ".."), { recursive: true }); cpSync(join(repo, p), join(root, p), { recursive: true });
    }
    const check = () => spawnSync(process.execPath, [join(root, "tools/gen-capabilities.mjs"), "--check"], { encoding: "utf8" });
    expect(check().status).toBe(0);
    const todos = join(root, "docs/guide/todos.md");
    writeFileSync(todos, readFileSync(todos, "utf8").replace(/<!-- hr-capability: An agent/, "<!-- hr-capability: A changed agent"));
    const r = check();
    expect(r.status).toBe(1); expect(r.stderr).toMatch(/is stale/);
    expect(src("tools/local-ci.sh")).toContain('node tools/gen-capabilities.mjs --check || fail "the HR capabilities list is stale or a guide doc has no hr-capability line"');
  });

  it("5. it stays under 1.5k tokens (the generator refuses more), and no other agent's frame carries it", async () => {
    const g = await gen();
    expect(S.length).toBeLessThanOrEqual(g.MAX_CHARS); expect(g.MAX_CHARS / 3).toBeLessThanOrEqual(1500);
    const d = tmp("orcie-d1717b-");
    for (let i = 0; i < 50; i++) writeFileSync(join(d, `d${i}.md`), `<!-- hr-capability: ${"x".repeat(90)}; Settings -->\n`);
    expect(() => g.capabilitiesSection(d)).toThrow(/over 4500/);
    expect(roleFrame("worker")).toBe("");
    for (const f of [normalFrame("Pia", "worker", profile, undefined, ["a note"]), restrictedFrame("Pia", profile), profileFrame("Pia", profile)]) expect(f).not.toContain("What Orcie can do now");
  });

  it("6. asked which features a new agent can use, HR's turn (fake provider) has the list and its reply names them; a worker's has none", async () => {
    const dir = tmp("orcie-d1717s-"); const keyDir = tmp("orcie-d1717k-");
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, hrProviderId: "fake", serverKeyPath: join(keyDir, "server.key") });
    const owner = await ownerSession(srv.url, dir, false);
    const token = readFileSync(join(dir, "service-token"), "utf8").trim();
    const call = (m: string, p: string, body?: unknown, auth = { cookie: owner.cookie, "x-csrf-token": owner.csrf } as Record<string, string>) =>
      fetch(`${srv!.url}${p}`, { method: m, headers: { "content-type": "application/json", ...auth }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const ctl = (m: string, p: string, body?: unknown) => call(m, p, body, { authorization: `Bearer ${token}` });
    const turns = async () => ((await (await ctl("GET", "/api/test/turns")).json()) as { turns: Array<{ agentId: string; system: string }> }).turns;
    const names = items.map((l) => l.slice(2, l.indexOf(". Turn on:")));
    expect((await ctl("POST", "/api/test/script", { replies: [{ text: `A new agent can use: ${names.join("; ")}.` }] })).status).toBe(200);
    expect((await call("POST", "/api/conversations/dm-hr/messages", { text: "which features can a new agent use?", clientMessageId: "q1" })).status).toBeLessThan(300);
    await srv.idle();
    expect((await turns()).filter((t) => t.agentId === "hr").at(-1)!.system).toContain(S);
    const reply = ((await (await call("GET", "/api/conversations/dm-hr/messages")).json()) as { messages: Array<{ text: string }> }).messages.at(-1)!.text;
    for (const n of names) expect(reply).toContain(n);
    const pia = (await (await call("POST", "/api/agents", { name: "Pia", providerId: "fake" })).json()) as { id: string; dmId: string };
    expect((await call("POST", `/api/conversations/${pia.dmId}/messages`, { text: "which features can a new agent use?", clientMessageId: "q2" })).status).toBeLessThan(300);
    await srv.idle();
    const w = (await turns()).filter((t) => t.agentId === pia.id).at(-1)!;
    expect(w.system).not.toBe(""); expect(w.system).not.toContain("What Orcie can do now");
  });

  // Met (Q96) [automapal-orcie-fe-2]: design docs with an hr-capability line are read too; d1632 and d1660 carry one.
  it("7. the list also covers the user-facing design docs: the issue's sign-in plugins (#1632) and signed-in devices (#1660)", () => {
    expect(src("tools/gen-capabilities.mjs")).toMatch(/docs\/design/);
    expect(S).toMatch(/\(docs\/design\/d1632-signin-plugins\.md\)$/m); expect(S).toMatch(/\(docs\/design\/d1660-sessions\.md\)$/m);
    expect(S).toMatch(/sign-in plugin/i);
    expect(S).toMatch(/signed-in devices|sessions/i);
  });
});
