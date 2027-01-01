// #1001 acceptance audit [automapal-orcie-be-3]: an install signed in to OpenAI only. One test per criterion of the issue
// ("HR starts on OpenAI with no Claude prompt; the openai image's pinned Codex CLI runs a turn"), as fixed by PR #1036.
// Gap (it.fails): the pinned Codex CLI runs a real turn only on the CI host (codex-gate). The built openai image is checked for
// `codex --version` and file ownership, but no turn runs through its Codex CLI (Gemini's image check runs one) and the image's
// Codex version is never compared with the pin.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultModel } from "@orcie/contract";
import { down, setup, up, type Deps } from "../../src/cli/ops.js";
import { openFileCredentials } from "../../src/adapters/file-credentials.js";
import { FakeRuntime } from "../../src/adapters/fake-runtime.js";
import { startServer, type RunningServer } from "../../src/adapters/http/server.js";
import { FakeProvider } from "../../src/adapters/fake-provider.js";
import { createProviderRegistry } from "../../src/domain/provider-registry.js";
import { hrProviderFor, registeredSignIn } from "../../src/domain/hr-provider.js";
import { ownerSession } from "../../test-support/browser-auth.js";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const repo = join(import.meta.dirname, "../../../..");
const src = (p: string) => readFileSync(join(repo, p), "utf8");
const OPENAI_KEY = JSON.stringify({ kind: "chatgpt", accessToken: "eyJchatgpt-access-0123456789", accountId: "acct_1" });

let root = ""; let dataDir = ""; let srv: RunningServer | undefined;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "orcie-d1001-")); dataDir = join(root, ".data"); mkdirSync(join(root, "packages/server/dist"), { recursive: true }); writeFileSync(join(root, "packages/server/dist/main.js"), ""); });
afterEach(async () => { await srv?.stop(); srv = undefined; rmSync(root, { recursive: true, force: true }); });

/** The CLI's deps with a fake Docker (as ops.test.ts's world); `codexBuild` is the exit code of the Codex image build. */
function cli(o: { codexBuild?: number; over?: Partial<Deps> } = {}) {
  const logs: string[] = []; const alive = new Set<number>(); const healthy = { value: false }; const signIns: string[] = [];
  const credentials = openFileCredentials(dataDir, "default"); let n = 0;
  const deps: Deps = {
    root, dataDir, workspaceId: "default", credentials, runtime: new FakeRuntime(), nodeVersion: "v24.22.3",
    log: (l) => logs.push(l), ask: async (_q, f) => f, confirm: async () => false,
    run: async (cmd, args) => ({ code: cmd === "docker" && args.includes("packages/agent/Dockerfile.codex") ? o.codexBuild ?? 0 : 0, stdout: "1.0.0\n", stderr: "" }),
    portFree: async () => true,
    get: async (u) => (u.endsWith("/api/health") ? (healthy.value ? { status: 200, body: { ok: true } } : undefined) : u.endsWith("/api/status") ? { status: 200, body: { version: "0.0.1", build: "abc" } } : undefined),
    post: async () => ({ status: 200, body: { link: "http://127.0.0.1:8088/api/local-signin?t=x" } }),
    spawnServer: () => { mkdirSync(dataDir, { recursive: true }); writeFileSync(join(dataDir, "service-token"), "tok-1234567890\n"); const pid = 4000 + ++n; alive.add(pid); healthy.value = true; return pid; },
    alive: (pid) => alive.has(pid), signal: (pid, sig) => { if (sig === "SIGTERM" || sig === "SIGKILL") { alive.delete(pid); healthy.value = false; } },
    sleep: async () => {},
    signInClaude: async () => { signIns.push("claude"); },
    ...o.over,
  };
  return { deps, logs, signIns };
}

/** As main.ts: Claude always registered, OpenAI only once its image exists; `stored` is what the credential store holds. */
async function boot(o: { openaiImage: boolean; stored: string[] }) {
  const providers = createProviderRegistry();
  const claude = new FakeProvider("claude"); claude.login = o.stored.includes("claude") ? "ok" : "missing"; providers.register(claude);
  if (o.openaiImage) { const openai = new FakeProvider("openai"); openai.login = o.stored.includes("openai") ? "ok" : "missing"; providers.register(openai); }
  const hr = hrProviderFor(registeredSignIn(providers.ids(), (id) => o.stored.includes(id)), "sonnet");
  srv = await startServer({ port: 0, dataDir: join(root, "srv"), testLogin: true, providers, hrProviderId: hr.providerId, hrModel: hr.model });
  return { hr, providers };
}

describe("#1001 audit: an install signed in to OpenAI only", () => {
  it("1. HR's start provider is OpenAI with OpenAI's default model, chosen in main.ts from registered providers' sign-ins only", () => {
    expect(hrProviderFor(registeredSignIn(["claude", "openai"], (id) => id === "openai"), "sonnet")).toEqual({ providerId: "openai", model: defaultModel("openai") });
    expect(src("packages/server/src/main.ts")).toMatch(/const hrStart = real \? hrProviderFor\(registeredSignIn\(real\.providers\.ids\(\), \(id\) => openFileCredentials\(dataDir, workspaceId\)\.get\("provider", id\) !== undefined\), /);
  });

  it("2. the server starts with HR on OpenAI, and HR's DM never names Claude", async () => {
    await boot({ openaiImage: true, stored: ["openai"] });
    await srv!.idle();
    const hr = srv!.store.agent("hr")!;
    expect(hr.providerId).toBe("openai");
    const { cookie, csrf } = await ownerSession(srv!.url, join(root, "srv"), false);
    const msgs = (await (await fetch(`${srv!.url}/api/conversations/${hr.dmId}/messages`, { headers: { cookie, "x-csrf-token": csrf } })).json()) as { messages: Array<{ text: string }> };
    expect(msgs.messages.filter((m) => /claude/i.test(m.text))).toEqual([]);
  });

  it("3. OpenAI signed in before its Codex image exists: the server still starts (the old choice made it refuse)", async () => {
    const b = await boot({ openaiImage: false, stored: ["openai"] });
    expect(b.hr.providerId).toBe("claude");
    expect(srv!.store.agent("hr")!.providerId).toBe("claude");
    const before = hrProviderFor((id) => id === "openai", "sonnet");
    await expect(startServer({ port: 0, dataDir: join(root, "srv-old"), testLogin: true, providers: b.providers, hrProviderId: before.providerId, hrModel: before.model })).rejects.toThrow(/HR agent's provider "openai" is not registered/);
  });

  it("4. setup asks for no Claude sign-in and names no Claude", async () => {
    const c = cli({ over: { interactive: true } });
    expect(await setup(c.deps, { fake: false })).toBe(0);
    expect(c.signIns).toEqual([]);
    expect(c.logs.join("\n")).not.toMatch(/claude/i);
    await down(c.deps);
  });

  it("5. up names no Claude: with OpenAI signed in nothing is asked; with its image failed, OpenAI is named", async () => {
    // [automapal-orcie-be-3]: OpenAI signs in before setup, since setup builds only the provider images that are signed in (#385).
    const ok = cli();
    ok.deps.credentials.remove("provider", "claude"); ok.deps.credentials.put("provider", "openai", OPENAI_KEY);
    expect(await setup(ok.deps)).toBe(0); await down(ok.deps);
    ok.logs.length = 0; expect(await up(ok.deps)).toBe(0); await down(ok.deps);
    expect(ok.logs.join("\n")).not.toMatch(/Claude|No AI provider is signed in|OpenAI is signed in but/);
    rmSync(dataDir, { recursive: true, force: true });
    const failed = cli({ codexBuild: 1 });
    failed.deps.credentials.remove("provider", "claude"); failed.deps.credentials.put("provider", "openai", OPENAI_KEY);
    expect(await setup(failed.deps)).toBe(0); await down(failed.deps);
    failed.logs.length = 0; expect(await up(failed.deps)).toBe(0); await down(failed.deps);
    expect(failed.logs.join("\n")).toMatch(/OpenAI is signed in but its agent image isn't set up/);
    expect(failed.logs.join("\n")).not.toMatch(/Claude/);
  });

  it("6. with nothing signed in, up and doctor point at any provider, not Claude", async () => {
    const c = cli();
    expect(await setup(c.deps)).toBe(0); await down(c.deps);
    c.deps.credentials.remove("provider", "claude");
    c.logs.length = 0; expect(await up(c.deps)).toBe(0); await down(c.deps);
    expect(c.logs.join("\n")).toMatch(/No AI provider is signed in: agents wait until you sign in .*provider signin <name>/);
    expect(c.logs.join("\n")).not.toMatch(/Claude/);
    const fix = src("packages/server/src/cli/fleet.ts").split("\n").find((l) => l.includes('name: "AI providers", level: "fail"'))!;
    expect(fix).toContain("`orcie provider signin <name>`");
    expect(fix).not.toMatch(/claude/i);
  });

  it("7. the Codex image fetches the pinned CLI through the mirrors, and CI runs a turn with that pinned CLI", () => {
    const stage = src("packages/agent/Dockerfile.codex").split(/^FROM /m).find((s) => s.includes(" AS codex"))!.replace(/\\\n/g, " ");
    expect(stage).toMatch(/^RUN sh \/tmp\/docker-mirrors\.sh && .*bin="\$\(\/tools\/fetch-codex\.sh "\$a" \/fetch\)" && install -m 0755 "\$bin" \/codex/m);
    const fetch = src("tools/fetch-codex.sh");
    expect(fetch).toMatch(/npm pack "@openai\/codex@\$\{CODEX_VERSION\}-linux-\$\{arch\}"/);
    expect(fetch).toMatch(/if \[ "\$got" != "\$want" \]; then .*does not match the pin/);
    expect(src("tools/versions.env")).toMatch(/^CODEX_VERSION=\d+\.\d+\.\d+$/m);
    const jobs = src("tools/ci-docker/jobs.sh");
    expect(jobs).toContain('bin=$(tools/fetch-codex.sh "$carch" "$RUNNER_TEMP/codex")');
    expect(jobs).toContain('"$bin" --version | grep -qx "codex-cli ${CODEX_VERSION}" || fail "unexpected Codex version"');
    expect(jobs).toContain('grep -q "with the real Codex CLI against the mock" /tmp/codex-runner.log || fail "the real-CLI case did not run"');
    expect(jobs).toMatch(/docker build -q -f packages\/agent\/Dockerfile\.codex -t orcie-agent-codex:ci \. >\/dev\/null\npackages\/agent\/test\/codex-image-check\.sh orcie-agent-codex:ci/);
  });

  it.fails("8. gap: the built openai image's own Codex CLI never runs a turn in CI, and its version isn't checked against the pin", () => {
    const check = src("packages/agent/test/codex-image-check.sh");
    expect(check).toMatch(/codex --version \| grep -q(x)? "\^?codex-cli \$\{?CODEX_VERSION/);
    expect(check).toMatch(/createCodexRunner|real-turn/);
  });
});
