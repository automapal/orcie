// #455 acceptance audit [automapal-orcie-be-4] (lead queue Q12, #8572). One test per criterion in issue 455 (every agent is admin
// (sudo) of its container and keeps its vault access; D152). A plain `it` is a criterion main meets; `it.fails` marks a gap, with its
// reason in the title. Where a behaviour test already exists, this pins that it is still there (by title) and checks the rule cheaply.
// Base 66090d3b. Gap: 12 (the Docker run of d71-sudo.docker.test.ts is opt-in and not recorded on the issue; the commander owns it).
// Not a criterion, noted in the PR: D152's status in ARCHITECTURE is still "Proposed".
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { agentSecurityFlags, SUDO_GITCONFIG, SUDO_RO_DIRS } from "../../src/adapters/docker-runtime.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { ownerSession } from "../../test-support/browser-auth.js";

const ROOT = new URL("../../../../", import.meta.url);
const src = (rel: string) => readFileSync(new URL(rel, ROOT), "utf8");
const walk = (rel: string): string[] => readdirSync(new URL(rel, ROOT)).flatMap((n) => {
  const p = `${rel}/${n}`;
  return statSync(new URL(p, ROOT)).isDirectory() ? walk(p) : /\.(ts|tsx|json)$/.test(n) ? [p] : [];
});
/** A test title that must still exist in a file (the behaviour test this criterion leans on). */
const hasTest = (rel: string, title: string) => expect(src(rel), `${rel}: "${title}"`).toContain(title);

describe("#455 acceptance audit", () => {
  let srv: RunningServer | undefined; let dir = ""; let keyDir = "";
  afterEach(async () => { await srv?.stop(); srv = undefined; if (dir) rmSync(dir, { recursive: true, force: true }); if (keyDir) rmSync(keyDir, { recursive: true, force: true }); dir = keyDir = ""; });
  async function stack() {
    dir = mkdtempSync(join(tmpdir(), "orcie-d455-")); keyDir = mkdtempSync(join(tmpdir(), "orcie-d455-key-"));
    const providers = createProviderRegistry(); const fake = new FakeProvider("fake"); providers.register(fake);
    srv = await startServer({ port: 0, dataDir: dir, testLogin: true, providers, hrProviderId: "fake", serverKeyPath: join(keyDir, "server.key") });
    const { cookie, csrf } = await ownerSession(srv.url, dir, true);
    const call = async (method: string, path: string, body?: unknown) => {
      const r = await fetch(`${srv!.url}${path}`, { method, headers: { "content-type": "application/json", cookie, "x-csrf-token": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      return { status: r.status, body: r.status === 204 ? undefined : await r.json() as any };
    };
    const agents = async () => (await call("GET", "/api/agents")).body.agents as Array<{ id: string; role?: string; sudo?: boolean }>;
    return { fake, call, agents };
  }

  it("1: sudo is on for a new container agent; HR and an external agent get none, and the switch refuses them", async () => {
    const s = await stack();
    const a = (await s.call("POST", "/api/agents", { name: "Builder", providerId: "fake" })).body as { id: string };
    const ext = (await s.call("POST", "/api/agents/external", { name: "Cody" })).body.agent.id as string;
    const all = await s.agents();
    expect(all.find((x) => x.id === a.id)?.sudo).toBe(true);
    expect(all.find((x) => x.id === ext)?.sudo).toBeUndefined();
    const hr = all.find((x) => x.role === "hr");
    expect(hr).toBeDefined();
    expect(hr!.sudo).toBeUndefined();
    expect((await s.call("PUT", `/api/agents/${ext}/sudo`, { on: true })).status).toBe(409);
    // host-session agents: the same rule in the store (no container, so no sudo)
    expect(src("packages/server/src/adapters/sqlite-store.ts")).toMatch(/role !== "hr" && [^\n]*providerId !== EXTERNAL[^\n]*providerId !== HOST/);
  });

  it("2: existing agents get sudo through a one-time migration that skips HR, host-session, external and an owner's explicit off", () => {
    hasTest("packages/server/test/runtime/d71-sudo.test.ts", "D152 migration: existing agents get sudo once, HR and an owner's explicit off are skipped");
    const store = src("packages/server/src/adapters/sqlite-store.ts");
    const m = store.slice(store.indexOf("sudo_default"), store.indexOf("sudo_default") + 1500);
    for (const w of ["'hr'", "agent.sudo", "-> false"]) expect(m).toContain(w);
    expect(m).toMatch(/EXTERNAL|external/);
    expect(m).toMatch(/HOST|host/);
  });

  it("3: the owner's switch stays (closed body, audited) and the container changes only when idle, on the next ensure", () => {
    hasTest("packages/server/test/runtime/d71-sudo.test.ts", "D152: on for a new agent; off and on by the owner, audited; a closed body");
    hasTest("packages/server/test/agent/agent-containers-limits.test.ts", "turning sudo on never removes a container: only ensure (the next start) carries the new spec");
    const server = src("packages/server/src/adapters/http/server.ts");
    const route = server.slice(server.indexOf('case "PUT /api/agents/:id/sudo"'), server.indexOf('case "PUT /api/agents/:id/sudo"') + 1500);
    expect(route).toContain("store.setSudo(");
    expect(route).not.toMatch(/containers\??\.(remove|stop|recreate)\(/);
  });

  it("4: vault_sudo, grant_sudo and sudo_has_grants are gone from the server and web code (comments aside); passwords.err.sudo from both catalogs", () => {
    const hits = [...walk("packages/server/src"), ...walk("apps/web/src")].flatMap((f) => src(f).split("\n").map((line, i) => ({ f, i, line })))
      .filter(({ line }) => /vault_sudo|grant_sudo|sudo_has_grants/.test(line.replace(/\/\/.*$/, "").replace(/\/\*.*?\*\//g, "")));
    expect(hits.map(({ f, i }) => `${f}:${i + 1}`)).toEqual([]);
    for (const c of ["en", "zh-CN"]) expect(Object.keys(JSON.parse(src(`apps/web/src/i18n/${c}.json`)))).not.toContain("passwords.err.sudo");
  });

  it("5: a sudo agent gets its secret; vault.get, vault.fill and codehost.use keep the (sudo) tag", async () => {
    const s = await stack();
    const a = (await s.call("POST", "/api/agents", { name: "Rooty", providerId: "fake" })).body as { id: string; dmId: string };
    const e = (await s.call("POST", "/api/vault", { service: "Bank", account: "me@example.com", secret: "Canary-455-long-secret", url: "https://login.example/" })).body as { id: string };
    expect((await s.call("PUT", `/api/vault/${e.id}/grants`, { agentIds: [a.id] })).status).toBe(200);
    s.fake.script([{ tools: [{ name: "vault_get", args: { service: "Bank" } }] }]);
    expect((await s.call("POST", `/api/conversations/${a.dmId}/messages`, { text: "sign in", clientMessageId: "m-455" })).status).toBe(201);
    await srv!.idle();
    expect(s.fake.turns.at(-1)!.toolResults[0]!.ok).toBe(true);
    const lines = ((await s.call("GET", "/api/audit?kind=vault.get")).body.entries as Array<{ agentId?: string; detail: string }>).filter((x) => x.agentId === a.id);
    expect(lines.map((x) => x.detail)).toEqual([expect.stringMatching(/ \(sudo\)$/)]);
    expect(src("packages/server/src/domain/vault-tools.ts")).toMatch(/\(kind === "vault\.get" \|\| kind === "vault\.fill"\) && o\.sudo\?\.\(ctx\.agentId\) \? `\$\{detail\} \(sudo\)`/);
    expect(src("packages/server/src/domain/code-host.ts")).toContain('unscoped ? " (sudo, unscoped)" : sudo ? " (sudo)" : ""');
  });

  it("6: D73 holds (as amended by #1017 GitLab and #1704 allow anyway): a sudo agent gets no broad token, refused token_scope", () => {
    hasTest("packages/server/test/security/code-host.test.ts", "D73: an agent with sudo gets only a fine-grained token; a classic or OAuth token is refused token_scope at grant and at use");
    const ch = src("packages/server/src/domain/code-host.ts");
    const gate = ch.slice(ch.indexOf("if (sudo && !unscoped)"), ch.indexOf("if (sudo && !unscoped)") + 600);
    expect(gate).toContain("codeHostSudoTokenKind(host, password)");
    expect(gate).toContain('refuse("token_scope:not_allowed")');
  });

  it("7: a sudo container mounts Orcie's own files read-only (the issue's paths), git reads its system config from there", () => {
    hasTest("packages/server/test/runtime/d71-sudo.test.ts", "a sudo container mounts Orcie's own files read-only");
    for (const d of ["/app", "/etc/claude-code", "/opt/claude-code", "/opt/dsh", "/usr/local/bin"]) expect(SUDO_RO_DIRS).toContain(d);
    expect(SUDO_GITCONFIG.startsWith("/usr/local/share/orcie/")).toBe(true);
    expect(SUDO_RO_DIRS).toContain("/usr/local/share/orcie");
    expect(src("packages/server/src/adapters/docker-runtime.ts")).toContain("`GIT_CONFIG_SYSTEM=${SUDO_GITCONFIG}`");
    // and no NET_ADMIN, so root can't lift the network hold (criterion 9)
    expect(agentSecurityFlags(true)).not.toContain("NET_ADMIN");
  });

  it("8: /etc/ld.so.preload is cleared at start, checked each turn, and a non-empty one refuses the vault (vault.refused tampered)", () => {
    expect(src("packages/server/src/adapters/docker-runtime.ts")).toContain("rm -f /etc/ld.so.preload");
    hasTest("packages/server/test/agent/agent-containers-limits.test.ts", "clean preload: not tampered; non-empty or unreadable: tampered, until the next clean start");
    expect(src("packages/server/src/domain/vault-tools.ts")).toMatch(/if \(o\.tampered\?\.\(ctx\.agentId\)\) \{ record\(ctx, "vault\.refused", `\$\{name\} tampered`\)/);
    expect(src("packages/server/src/adapters/http/server.ts")).toContain("tampered: (agentId) => opts.containers?.tampered?.(agentId) === true");
  });

  it("9: the network hold after vault_get is unchanged for a sudo agent", () => {
    hasTest("packages/server/test/browser/vault-egress.test.ts", "a sudo agent (root in its container) is held exactly like any other after vault_get");
  });

  it("10: D152 in ARCHITECTURE supersedes D71's password rule and writes down the accepted risk; GAPS no longer states the old rule", () => {
    const d152 = src("docs/ARCHITECTURE.md").split("\n").find((l) => l.startsWith("| D152 |"))!;
    expect(d152).toContain("issue #455");
    expect(d152).toContain("Supersedes D71's password rule");
    expect(d152).toContain("**Accepted risk:** root can still read a password the agent fetched");
    const gaps = src("docs/GAPS.md");
    expect(gaps).not.toMatch(/can't use passwords/);
    expect(gaps).toContain("D152 (#455): on by default, and an agent with sudo keeps it");
  });

  it("11: web: the grant list tags an agent 'admin (sudo)' in en and zh-CN, and the sudo switch asks no confirmation", () => {
    hasTest("apps/web/test/agents/agents-sudo.test.tsx", "an agent with grants: sudo just turns on, no confirmation");
    hasTest("packages/e2e/tests/passwords-ui.spec.ts", "a password can be given to an agent with sudo, with no confirm");
    expect(JSON.parse(src("apps/web/src/i18n/en.json"))["passwords.sudoTag"]).toBe("admin (sudo)");
    expect(JSON.parse(src("apps/web/src/i18n/zh-CN.json"))["passwords.sudoTag"]).toBe("管理员（sudo）");
    expect(src("apps/web/src/AgentsSudoSection.tsx")).not.toMatch(/confirm|can no longer use its passwords/i);
  });

  it.fails("12 (gap: the Docker test, root can't write the read-only paths, is opt-in and no run is recorded on #455; the commander owns the run)", () => {
    const docker = src("packages/server/test/runtime/d71-sudo.docker.test.ts");
    expect(docker).toContain('describe.skipIf(!ON)("D71 sudo on real Docker"');
    // Met once CI runs it, or the run's result is written next to the test; neither is true on this base.
    const ci = readdirSync(new URL(".github/workflows/", ROOT)).map((n) => src(`.github/workflows/${n}`)).join("\n") + src("package.json");
    expect(ci).toMatch(/ORCIE_SUDO_DOCKER[=:] ?"?1/);
  });
});
